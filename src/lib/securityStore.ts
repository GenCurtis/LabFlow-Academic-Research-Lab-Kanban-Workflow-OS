import fs from 'fs/promises';
import path from 'path';
import type { LabMember } from '@/types';

/**
 * Server-only security state: member invites and login lockouts.
 *
 * Kept out of LabWorkspaceData on purpose. Nothing here is ever projected to a
 * client by GET /api/labflow or accepted from a client by PUT, and a failed
 * login does not rewrite the whole workspace (which, in Postgres mode, is a
 * delete-and-rebuild transaction). Lives next to the integration secrets in
 * LABFLOW_DATA_DIR, which the Docker deployments persist as a volume.
 *
 * Lock order: take withSecurityLock BEFORE withStoreLock, never inside it.
 * Login and registration hold this lock while they call into the workspace
 * store, so the reverse order would deadlock.
 */

export interface MemberInviteRecord {
  id: string;
  /** sha256 of the invite token; the token itself is only ever in the email link. */
  tokenHash: string;
  email: string;
  nameZh: string;
  nameEn: string;
  role: LabMember['role'];
  createdAt: string;
  createdById: string;
  createdByName: string;
  expiresAt: string;
  sentAt?: string;
  deliveredBy?: 'email' | 'manual';
  usedAt?: string;
  usedByMemberId?: string;
  revokedAt?: string;
}

export interface LoginGuardRecord {
  /** Consecutive failures since the last success or lock. */
  failures: number;
  /** Consecutive locks without a successful login; drives the backoff. */
  lockCount: number;
  lockedUntil?: string;
  lastFailureAt?: string;
}

export interface SecurityState {
  invites: MemberInviteRecord[];
  loginGuards: Record<string, LoginGuardRecord>;
}

const MAX_INVITES = 500;
const RETAIN_CLOSED_INVITES_MS = 30 * 24 * 60 * 60_000;

let chain: Promise<unknown> = Promise.resolve();

export function withSecurityLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function securityFilePath(): string {
  const baseDir = process.env.LABFLOW_DATA_DIR || path.join(process.cwd(), '.data');
  return path.join(baseDir, 'labflow-security.json');
}

function emptyState(): SecurityState {
  return { invites: [], loginGuards: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeState(raw: unknown): SecurityState {
  if (!isRecord(raw)) return emptyState();
  const invites = Array.isArray(raw.invites)
    ? (raw.invites as MemberInviteRecord[]).filter(
        (invite) =>
          isRecord(invite) &&
          typeof invite.id === 'string' &&
          typeof invite.tokenHash === 'string' &&
          typeof invite.email === 'string' &&
          typeof invite.expiresAt === 'string'
      )
    : [];
  const loginGuards: Record<string, LoginGuardRecord> = {};
  if (isRecord(raw.loginGuards)) {
    for (const [key, guard] of Object.entries(raw.loginGuards)) {
      if (!isRecord(guard)) continue;
      loginGuards[key] = {
        failures: Number.isFinite(guard.failures) ? Number(guard.failures) : 0,
        lockCount: Number.isFinite(guard.lockCount) ? Number(guard.lockCount) : 0,
        lockedUntil: typeof guard.lockedUntil === 'string' ? guard.lockedUntil : undefined,
        lastFailureAt: typeof guard.lastFailureAt === 'string' ? guard.lastFailureAt : undefined,
      };
    }
  }
  return { invites, loginGuards };
}

export async function readSecurityState(): Promise<SecurityState> {
  const filePath = securityFilePath();
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
    throw error;
  }
  try {
    return sanitizeState(JSON.parse(raw));
  } catch {
    // Keep the evidence, start clean: pending invites become invalid (fail
    // closed) and lockouts reset; both are recoverable by an admin.
    await fs.rename(filePath, `${filePath}.corrupt-${Date.now()}`).catch(() => undefined);
    console.error('labflow-security.json was unreadable and has been quarantined');
    return emptyState();
  }
}

function prune(state: SecurityState, now: number): SecurityState {
  const invites = state.invites
    .filter((invite) => {
      const closedAt = Date.parse(invite.usedAt || invite.revokedAt || invite.expiresAt);
      return !Number.isFinite(closedAt) || now - closedAt < RETAIN_CLOSED_INVITES_MS;
    })
    .slice(-MAX_INVITES);
  const loginGuards: Record<string, LoginGuardRecord> = {};
  for (const [key, guard] of Object.entries(state.loginGuards)) {
    const locked = guard.lockedUntil && Date.parse(guard.lockedUntil) > now;
    if (guard.failures > 0 || guard.lockCount > 0 || locked) loginGuards[key] = guard;
  }
  return { invites, loginGuards };
}

export async function writeSecurityState(state: SecurityState): Promise<void> {
  const filePath = securityFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(prune(state, Date.now()), null, 2), 'utf8');
  await fs.rename(tempPath, filePath);
}
