import {
  appendSecurityAuditEvent,
  authenticateAdminPassword,
  authenticateMemberPin,
  findMemberSummary,
  type MemberAuthResult,
} from '@/lib/storeAuth';
import { alertSecurityContacts } from '@/lib/securityAlerts';
import {
  readSecurityState,
  withSecurityLock,
  writeSecurityState,
  type LoginGuardRecord,
} from '@/lib/securityStore';

/**
 * Consecutive-failure lockout for member PINs and the admin password.
 *
 * A 4-digit PIN has 10^4 values; per-IP rate limits alone do not stop a
 * distributed or proxy-spoofing guesser. After `maxFailures` wrong attempts the
 * account is locked for `baseLockMs`, doubling for each further lock (capped),
 * and the PI / system admins are told. A successful login resets the counters;
 * so does an admin unlock or PIN reset.
 */
export interface LockoutPolicy {
  maxFailures: number;
  baseLockMs: number;
  maxLockMs: number;
}

export const MEMBER_LOCKOUT_POLICY: LockoutPolicy = {
  maxFailures: 5,
  baseLockMs: 15 * 60_000,
  maxLockMs: 24 * 60 * 60_000,
};

// Softer for the admin password: it is long, and locking it hard would let an
// attacker keep the only admin out indefinitely.
export const ADMIN_LOCKOUT_POLICY: LockoutPolicy = {
  maxFailures: 10,
  baseLockMs: 15 * 60_000,
  maxLockMs: 60 * 60_000,
};

export const ADMIN_GUARD_KEY = '__admin__';
// Failures older than this no longer count toward the next lock or its backoff.
const FAILURE_MEMORY_MS = 24 * 60 * 60_000;
const SYSTEM_ACTOR = { id: 'system', name: 'LabFlow security', accessRole: 'SYSTEM', isAdmin: false };

export function lockDurationMs(policy: LockoutPolicy, lockCount: number): number {
  return Math.min(policy.maxLockMs, policy.baseLockMs * 2 ** Math.max(0, lockCount - 1));
}

export interface GuardStatus {
  locked: boolean;
  newlyLocked: boolean;
  lockedUntil?: string;
  retryAfterSeconds?: number;
  failures: number;
  failuresRemaining?: number;
  lockCount: number;
}

function activeLock(guard: LoginGuardRecord | undefined, now: number) {
  if (!guard?.lockedUntil) return null;
  const until = Date.parse(guard.lockedUntil);
  if (!Number.isFinite(until) || until <= now) return null;
  return { lockedUntil: guard.lockedUntil, retryAfterSeconds: Math.ceil((until - now) / 1000) };
}

async function guardedAttempt<T extends { ok: boolean }>(
  key: string,
  policy: LockoutPolicy,
  check: () => Promise<T>,
  countsAsFailure: (result: T) => boolean
): Promise<{ result: T | null; status: GuardStatus }> {
  return withSecurityLock(async () => {
    const now = Date.now();
    const state = await readSecurityState();
    const guard = state.loginGuards[key];
    const lock = activeLock(guard, now);
    if (lock) {
      return {
        result: null,
        status: { locked: true, newlyLocked: false, failures: guard.failures, lockCount: guard.lockCount, ...lock },
      };
    }

    const result = await check();
    if (result.ok) {
      if (guard) {
        delete state.loginGuards[key];
        await writeSecurityState(state);
      }
      return { result, status: { locked: false, newlyLocked: false, failures: 0, lockCount: 0 } };
    }
    if (!countsAsFailure(result)) {
      return {
        result,
        status: { locked: false, newlyLocked: false, failures: guard?.failures || 0, lockCount: guard?.lockCount || 0 },
      };
    }

    const lastFailure = guard?.lastFailureAt ? Date.parse(guard.lastFailureAt) : NaN;
    const remembered = guard && Number.isFinite(lastFailure) && now - lastFailure < FAILURE_MEMORY_MS;
    const failures = (remembered ? guard.failures : 0) + 1;
    const priorLocks = remembered ? guard.lockCount : 0;
    const lastFailureAt = new Date(now).toISOString();

    if (failures >= policy.maxFailures) {
      const lockCount = priorLocks + 1;
      const lockedUntil = new Date(now + lockDurationMs(policy, lockCount)).toISOString();
      state.loginGuards[key] = { failures: 0, lockCount, lockedUntil, lastFailureAt };
      await writeSecurityState(state);
      return {
        result,
        status: {
          locked: true,
          newlyLocked: true,
          lockedUntil,
          retryAfterSeconds: Math.ceil(lockDurationMs(policy, lockCount) / 1000),
          failures,
          lockCount,
        },
      };
    }
    state.loginGuards[key] = { failures, lockCount: priorLocks, lastFailureAt };
    await writeSecurityState(state);
    return {
      result,
      status: {
        locked: false,
        newlyLocked: false,
        failures,
        failuresRemaining: policy.maxFailures - failures,
        lockCount: priorLocks,
      },
    };
  });
}

async function reportLock(
  subjectId: string,
  subjectName: string,
  status: GuardStatus,
  kind: 'member' | 'admin'
): Promise<void> {
  const what = kind === 'admin' ? 'Admin password' : `PIN for ${subjectName}`;
  const summary = `${what} locked after ${status.failures} failed attempts until ${status.lockedUntil} (lock #${status.lockCount})`;
  await appendSecurityAuditEvent(
    SYSTEM_ACTOR,
    kind === 'admin' ? 'ADMIN_LOCKED' : 'MEMBER_LOCKED',
    kind === 'admin' ? [] : [subjectId],
    summary
  ).catch((error) => console.error('Failed to audit login lockout', error));

  const zhWho = kind === 'admin' ? '管理员密码' : `成员「${subjectName}」的 PIN`;
  void alertSecurityContacts({
    subject:
      kind === 'admin' ? 'Admin sign-in locked / 管理员登录已锁定' : `Account locked: ${subjectName} / 账号已锁定`,
    lines: [
      `${zhWho}连续输错 ${status.failures} 次，已锁定至 ${status.lockedUntil}（第 ${status.lockCount} 次锁定）。`,
      '如果不是本人操作，可能有人在尝试猜测密码。可在「设置 → 成员管理」中解除锁定或重置 PIN。',
      `${summary}.`,
      'If this was not the account owner, someone may be guessing the credential. Unlock or reset it under Settings → Members.',
    ],
  });
}

export interface MemberLoginOutcome extends MemberAuthResult {
  lock?: GuardStatus;
}

export async function attemptMemberLogin(memberId: string, pin: string): Promise<MemberLoginOutcome> {
  const { result, status } = await guardedAttempt(
    memberId,
    MEMBER_LOCKOUT_POLICY,
    () => authenticateMemberPin(memberId, pin),
    (outcome) => outcome.error === 'INVALID_PIN'
  );
  if (status.newlyLocked) {
    const member = await findMemberSummary(memberId);
    await reportLock(memberId, member?.name || memberId, status, 'member');
  }
  if (status.locked) return { ok: false, error: 'MEMBER_LOCKED', lock: status };
  return { ...(result as MemberAuthResult), lock: status };
}

export async function attemptAdminLogin(
  password: string
): Promise<{ valid: boolean; token?: string; lock: GuardStatus }> {
  const { result, status } = await guardedAttempt(
    ADMIN_GUARD_KEY,
    ADMIN_LOCKOUT_POLICY,
    async () => {
      const auth = await authenticateAdminPassword(password);
      return { ok: auth.valid, token: auth.token };
    },
    (outcome) => !outcome.ok
  );
  if (status.newlyLocked) await reportLock('admin', 'Admin', status, 'admin');
  if (status.locked || !result) return { valid: false, lock: status };
  return { valid: result.ok, token: result.token, lock: status };
}

export interface LoginGuardView {
  key: string;
  failures: number;
  lockCount: number;
  lockedUntil?: string;
  locked: boolean;
  lastFailureAt?: string;
}

export async function listLoginGuards(): Promise<LoginGuardView[]> {
  const state = await withSecurityLock(readSecurityState);
  const now = Date.now();
  return Object.entries(state.loginGuards).map(([key, guard]) => ({
    key,
    failures: guard.failures,
    lockCount: guard.lockCount,
    lockedUntil: guard.lockedUntil,
    locked: Boolean(activeLock(guard, now)),
    lastFailureAt: guard.lastFailureAt,
  }));
}

/** Clears counters for `key`. Returns false when there was nothing to clear. */
export async function clearLoginGuard(key: string): Promise<boolean> {
  return withSecurityLock(async () => {
    const state = await readSecurityState();
    if (!state.loginGuards[key]) return false;
    delete state.loginGuards[key];
    await writeSecurityState(state);
    return true;
  });
}

export async function unlockLogin(
  key: string,
  actor: { id: string; name: string; accessRole: string; isAdmin: boolean }
): Promise<boolean> {
  const cleared = await clearLoginGuard(key);
  if (cleared) {
    const subject = key === ADMIN_GUARD_KEY ? null : await findMemberSummary(key);
    await appendSecurityAuditEvent(
      actor,
      'MEMBER_UNLOCKED',
      key === ADMIN_GUARD_KEY ? [] : [key],
      key === ADMIN_GUARD_KEY
        ? 'Admin sign-in lock cleared'
        : `Login lock cleared for ${subject?.name || key}`
    );
  }
  return cleared;
}
