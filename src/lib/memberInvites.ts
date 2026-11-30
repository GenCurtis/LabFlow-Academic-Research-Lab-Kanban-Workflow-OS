import crypto from 'crypto';
import type { LabMember, ViewMode } from '@/types';
import { getResolvedIntegrationSecrets } from '@/lib/integrationStore';
import { sendEmailDigestMessage, type ChannelDeliveryResult } from '@/lib/notificationDispatcher';
import { escapeHtml } from '@/lib/securityAlerts';
import {
  readSecurityState,
  withSecurityLock,
  writeSecurityState,
  type MemberInviteRecord,
} from '@/lib/securityStore';
import {
  appendSecurityAuditEvent,
  isEmailRegistered,
  MEMBER_EMAIL_PATTERN,
  MEMBER_NAME_MAX_LENGTH,
  registerMember,
  SELF_REGISTRATION_ROLES,
  type MemberAuthResult,
} from '@/lib/storeAuth';

/**
 * Invite-only registration.
 *
 * A lab manager issues an invite for one email address and role. The receiver
 * gets an email with a link that carries a random 256-bit token; the server
 * stores only its sha256. Opening the link shows a registration form prefilled
 * from the invite, so the receiver never handles a code. The token is single
 * use, expires, and can be revoked or re-issued (which rotates it).
 */

export const INVITE_DEFAULT_DAYS = 7;
export const INVITE_MAX_DAYS = 30;

export type InviteStatus = 'PENDING' | 'USED' | 'EXPIRED' | 'REVOKED';

export interface InviteSummary {
  id: string;
  email: string;
  nameZh: string;
  nameEn: string;
  role: LabMember['role'];
  status: InviteStatus;
  createdAt: string;
  createdByName: string;
  expiresAt: string;
  sentAt?: string;
  deliveredBy?: 'email' | 'manual';
  usedAt?: string;
  usedByMemberId?: string;
}

/** What the receiver sees before registering. No token, no issuer id. */
export interface InvitePreview {
  email: string;
  nameZh: string;
  nameEn: string;
  role: LabMember['role'];
  expiresAt: string;
  invitedBy: string;
}

export interface InviteIssuer {
  id: string;
  name: string;
  accessRole: string;
  isAdmin: boolean;
}

export interface InviteDelivery {
  delivered: boolean;
  /** Present only when email delivery did not happen, so a manager can forward it by hand. */
  link?: string;
  reason?: string;
}

type Failure = { ok: false; error: string };

export function hashInviteToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function inviteStatus(invite: MemberInviteRecord, now = Date.now()): InviteStatus {
  if (invite.revokedAt) return 'REVOKED';
  if (invite.usedAt) return 'USED';
  if (Date.parse(invite.expiresAt) <= now) return 'EXPIRED';
  return 'PENDING';
}

function summarize(invite: MemberInviteRecord): InviteSummary {
  return {
    id: invite.id,
    email: invite.email,
    nameZh: invite.nameZh,
    nameEn: invite.nameEn,
    role: invite.role,
    status: inviteStatus(invite),
    createdAt: invite.createdAt,
    createdByName: invite.createdByName,
    expiresAt: invite.expiresAt,
    sentAt: invite.sentAt,
    deliveredBy: invite.deliveredBy,
    usedAt: invite.usedAt,
    usedByMemberId: invite.usedByMemberId,
  };
}

function expiryFrom(days: unknown, now: number): string {
  const raw = typeof days === 'number' && Number.isFinite(days) ? Math.round(days) : INVITE_DEFAULT_DAYS;
  const clamped = Math.min(INVITE_MAX_DAYS, Math.max(1, raw));
  return new Date(now + clamped * 24 * 60 * 60_000).toISOString();
}

function findByToken(invites: MemberInviteRecord[], token: unknown): MemberInviteRecord | undefined {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return undefined;
  const digest = hashInviteToken(token);
  return invites.find((invite) => invite.tokenHash === digest);
}

export async function listInvites(): Promise<InviteSummary[]> {
  const state = await withSecurityLock(readSecurityState);
  return state.invites.map(summarize).reverse();
}

export interface CreateInviteInput {
  email: string;
  nameZh?: string;
  nameEn?: string;
  role: LabMember['role'];
  expiresInDays?: number;
}

export async function createInvite(
  input: CreateInviteInput,
  issuer: InviteIssuer
): Promise<{ ok: true; invite: InviteSummary; token: string } | Failure> {
  const email = (input.email || '').trim().toLowerCase();
  const nameZh = (input.nameZh || '').trim();
  const nameEn = (input.nameEn || '').trim();
  if (!email || email.length > 254 || !MEMBER_EMAIL_PATTERN.test(email)) {
    return { ok: false, error: 'INVALID_EMAIL' };
  }
  if (nameZh.length > MEMBER_NAME_MAX_LENGTH || nameEn.length > MEMBER_NAME_MAX_LENGTH) {
    return { ok: false, error: 'NAME_TOO_LONG' };
  }
  if (!SELF_REGISTRATION_ROLES.includes(input.role)) return { ok: false, error: 'INVALID_ROLE' };

  const created = await withSecurityLock(async () => {
    if (await isEmailRegistered(email)) return { ok: false as const, error: 'EMAIL_ALREADY_EXISTS' };
    const now = Date.now();
    const state = await readSecurityState();
    // One live invite per address: issuing again supersedes the old link.
    for (const invite of state.invites) {
      if (invite.email === email && inviteStatus(invite, now) === 'PENDING') {
        invite.revokedAt = new Date(now).toISOString();
      }
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const record: MemberInviteRecord = {
      id: `invite-${crypto.randomUUID()}`,
      tokenHash: hashInviteToken(token),
      email,
      nameZh,
      nameEn,
      role: input.role,
      createdAt: new Date(now).toISOString(),
      createdById: issuer.id,
      createdByName: issuer.name,
      expiresAt: expiryFrom(input.expiresInDays, now),
    };
    state.invites.push(record);
    await writeSecurityState(state);
    return { ok: true as const, invite: summarize(record), token };
  });
  if (created.ok) {
    await appendSecurityAuditEvent(issuer, 'MEMBER_INVITED', [created.invite.id], `Invite issued to ${email} as ${input.role}`);
  }
  return created;
}

/** Rotates the token (old links stop working) and extends the expiry. */
export async function reissueInvite(
  inviteId: string,
  issuer: InviteIssuer,
  expiresInDays?: number
): Promise<{ ok: true; invite: InviteSummary; token: string } | Failure> {
  const result = await withSecurityLock(async () => {
    const state = await readSecurityState();
    const invite = state.invites.find((item) => item.id === inviteId);
    if (!invite) return { ok: false as const, error: 'INVITE_NOT_FOUND' };
    if (invite.usedAt) return { ok: false as const, error: 'INVITE_USED' };
    if (await isEmailRegistered(invite.email)) return { ok: false as const, error: 'EMAIL_ALREADY_EXISTS' };
    const now = Date.now();
    const token = crypto.randomBytes(32).toString('base64url');
    invite.tokenHash = hashInviteToken(token);
    invite.revokedAt = undefined;
    invite.sentAt = undefined;
    invite.deliveredBy = undefined;
    invite.expiresAt = expiryFrom(expiresInDays, now);
    await writeSecurityState(state);
    return { ok: true as const, invite: summarize(invite), token };
  });
  if (result.ok) {
    await appendSecurityAuditEvent(issuer, 'MEMBER_INVITED', [inviteId], `Invite re-issued to ${result.invite.email}`);
  }
  return result;
}

export async function revokeInvite(inviteId: string, issuer: InviteIssuer): Promise<{ ok: boolean; error?: string }> {
  const result = await withSecurityLock(async () => {
    const state = await readSecurityState();
    const invite = state.invites.find((item) => item.id === inviteId);
    if (!invite) return { ok: false, error: 'INVITE_NOT_FOUND' };
    if (invite.usedAt) return { ok: false, error: 'INVITE_USED' };
    invite.revokedAt = invite.revokedAt || new Date().toISOString();
    await writeSecurityState(state);
    return { ok: true, email: invite.email };
  });
  if (result.ok) {
    await appendSecurityAuditEvent(issuer, 'MEMBER_INVITE_REVOKED', [inviteId], `Invite revoked for ${result.email}`);
  }
  return { ok: result.ok, error: result.error };
}

export async function previewInvite(token: unknown): Promise<{ ok: true; invite: InvitePreview } | Failure> {
  const state = await withSecurityLock(readSecurityState);
  const invite = findByToken(state.invites, token);
  if (!invite) return { ok: false, error: 'INVITE_INVALID' };
  const status = inviteStatus(invite);
  if (status !== 'PENDING') return { ok: false, error: `INVITE_${status}` };
  return {
    ok: true,
    invite: {
      email: invite.email,
      nameZh: invite.nameZh,
      nameEn: invite.nameEn,
      role: invite.role,
      expiresAt: invite.expiresAt,
      invitedBy: invite.createdByName,
    },
  };
}

export interface InviteRegistrationInput {
  nameZh: string;
  nameEn: string;
  pin: string;
  preferredViews?: ViewMode[];
  defaultView?: ViewMode;
}

/**
 * The only way to create a member without a manager session. Role and email
 * come from the invite, never from the request body.
 */
export async function registerWithInvite(
  token: unknown,
  input: InviteRegistrationInput
): Promise<MemberAuthResult> {
  return withSecurityLock(async () => {
    const state = await readSecurityState();
    const invite = findByToken(state.invites, token);
    if (!invite) return { ok: false, error: 'INVITE_INVALID' };
    const status = inviteStatus(invite);
    if (status !== 'PENDING') return { ok: false, error: `INVITE_${status}` };

    const result = await registerMember({
      nameZh: input.nameZh,
      nameEn: input.nameEn,
      role: invite.role,
      email: invite.email,
      pin: input.pin,
      preferredViews: input.preferredViews,
      defaultView: input.defaultView,
    });
    if (!result.ok || !result.member) return result;

    invite.usedAt = new Date().toISOString();
    invite.usedByMemberId = result.member.id;
    await writeSecurityState(state);
    return result;
  });
}

export function buildInviteLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/?invite=${encodeURIComponent(token)}`;
}

function buildInviteEmail(invite: InviteSummary, link: string) {
  const name = invite.nameZh || invite.nameEn || invite.email;
  const expires = invite.expiresAt.slice(0, 16).replace('T', ' ') + ' UTC';
  const lines = [
    `${name}，你好：`,
    `${invite.createdByName} 邀请你加入 LabFlow 实验室工作台。点击下面的链接完成注册（姓名、邮箱和角色已预填，你只需设置个人 PIN）：`,
    link,
    `链接仅可使用一次，将于 ${expires} 失效。如果你没有预期收到这封邮件，忽略即可。`,
    `Hi ${invite.nameEn || name},`,
    `${invite.createdByName} invited you to the LabFlow lab workspace. Open the link above to finish registration; your name, email and role are already filled in, you only choose a personal PIN.`,
    `The link works once and expires at ${expires}. If you did not expect this email, ignore it.`,
  ];
  const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.6">${lines
    .map((line) =>
      line === link
        ? `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 16px;background:#4f46e5;color:#fff;border-radius:8px;text-decoration:none">接受邀请 / Accept invite</a></p>`
        : `<p>${escapeHtml(line)}</p>`
    )
    .join('')}</div>`;
  return {
    subject: 'LabFlow 邀请 / You are invited to LabFlow',
    text: lines.join('\n\n'),
    html,
  };
}

/**
 * Emails the invite link. When no transport is configured (or delivery fails)
 * the link is returned once to the issuing manager to forward by hand; it is
 * never stored.
 */
export async function deliverInvite(
  invite: InviteSummary,
  token: string,
  fallbackBaseUrl: string,
  send: typeof sendEmailDigestMessage = sendEmailDigestMessage
): Promise<InviteDelivery> {
  const secrets = await getResolvedIntegrationSecrets();
  const link = buildInviteLink(secrets.appBaseUrl || fallbackBaseUrl, token);
  const message = buildInviteEmail(invite, link);
  let outcome: ChannelDeliveryResult;
  try {
    outcome = await send({ to: [invite.email], ...message, secrets });
  } catch (error) {
    outcome = { sent: false, error: error instanceof Error ? error.message : 'send failed' };
  }
  await withSecurityLock(async () => {
    const state = await readSecurityState();
    const record = state.invites.find((item) => item.id === invite.id);
    if (!record) return;
    record.sentAt = new Date().toISOString();
    record.deliveredBy = outcome.sent ? 'email' : 'manual';
    await writeSecurityState(state);
  });
  if (outcome.sent) return { delivered: true };
  return { delivered: false, link, reason: outcome.skipped || outcome.error || 'not_sent' };
}
