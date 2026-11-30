import crypto from 'crypto';
import type { AccessRole, AuditEvent, LabMember, ViewMode } from '@/types';
import {
  generateSessionSecret,
  hashPassword,
  signAdminToken,
  signMemberToken,
  verifyAdminToken,
  verifyMemberToken,
  verifyPasswordAsync,
} from '@/lib/auth';
import { appendCappedAuditLog, makeAuditEvent } from '@/lib/audit';
import { hashMemberPinAsync, needsPinRehash, verifyMemberPinAsync } from '@/lib/pinHash';
import {
  type PersistedWorkspaceRecord,
  readRecord,
  toPublicMember,
  withStoreLock,
  writeRecord,
} from '@/lib/storeCore';
import { generateInitialsAvatar } from '@/utils/avatar';
import { deriveAccessRole } from '@/utils/rbac';
import { sanitizePreferredViews } from '@/utils/viewPreferences';

function findUniqueMember<T extends { id: string }>(members: T[], id: string): T | null {
  const matches = members.filter((member) => member.id === id);
  return matches.length === 1 ? matches[0] : null;
}
export interface MemberAuthResult {
  ok: boolean;
  member?: LabMember;
  token?: string;
  revision?: number;
  error?: string;
}

export async function authenticateMemberPin(
  memberId: string,
  pin: string
): Promise<MemberAuthResult> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const target = findUniqueMember(rec.data.members, memberId);
    if (!target) return { ok: false, error: 'MEMBER_NOT_FOUND' };
    const derivedRole = deriveAccessRole(target);
    if (derivedRole === 'ADMIN_PI') {
      return { ok: false, error: 'ADMIN_PASSWORD_REQUIRED' };
    }
    if (pin.trim().length > 128) return { ok: false, error: 'INVALID_PIN' };

    if (target.pin) {
      if (!(await verifyMemberPinAsync(pin, target.pin))) {
        return { ok: false, error: 'INVALID_PIN' };
      }
      if (needsPinRehash(target.pin)) {
        const upgradedMember: LabMember = { ...target, pin: await hashMemberPinAsync(pin) };
        const nextRevision = rec.revision + 1;
        await writeRecord({
          ...rec,
          data: {
            ...rec.data,
            members: rec.data.members.map((member) =>
              member.id === target.id ? upgradedMember : member
            ),
          },
          revision: nextRevision,
          updatedAt: new Date().toISOString(),
          auditLog: appendCappedAuditLog(rec.auditLog, [
            makeAuditEvent(
              {
                id: target.id,
                name: target.nameEn || target.nameZh,
                accessRole: target.accessRole || 'STUDENT_RA',
                isAdmin: false,
              },
              'MEMBER_PIN_CHANGE',
              'member',
              [target.id],
              'Legacy PIN hash upgraded to scrypt',
              nextRevision
            ),
          ]),
        });
        return {
          ok: true,
          member: toPublicMember(upgradedMember),
          token: signMemberToken(
            rec.sessionSecret,
            upgradedMember.id,
            upgradedMember.accessRole || 'STUDENT_RA',
            upgradedMember.sessionVersion || 0
          ),
          revision: nextRevision,
        };
      }
      return {
        ok: true,
        member: toPublicMember(target),
        token: signMemberToken(
          rec.sessionSecret,
          target.id,
          target.accessRole || 'STUDENT_RA',
          target.sessionVersion || 0
        ),
        revision: rec.revision,
      };
    }

    // Accounts without a PIN are not self-claimable. An admin must set the
    // initial PIN from Members settings (POST /api/auth/member/reset), which
    // proves control of the account out of band.
    return { ok: false, error: 'ADMIN_PIN_RESET_REQUIRED' };
  });
}

export const SELF_REGISTRATION_ROLES: ReadonlyArray<LabMember['role']> = [
  'POSTDOC',
  'SENIOR_PHD',
  'PHD_CANDIDATE',
  'RA',
  'VISITING_SCHOLAR',
];

export const MEMBER_NAME_MAX_LENGTH = 80;
export const MEMBER_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Registration is reached only through `registerWithInvite`
 * (src/lib/memberInvites.ts), which supplies the invite's role and email.
 */
export interface RegisterMemberInput {
  nameZh: string;
  nameEn: string;
  role: LabMember['role'];
  email?: string;
  pin: string;
  preferredViews?: ViewMode[];
  defaultView?: ViewMode;
}

export async function registerMember(
  input: RegisterMemberInput
): Promise<MemberAuthResult> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const nameZh = input.nameZh.trim();
    const nameEn = input.nameEn.trim();
    const displayName = nameEn || nameZh;
    const pin = input.pin.trim();
    if (!displayName) return { ok: false, error: 'NAME_REQUIRED' };
    if (nameZh.length > MEMBER_NAME_MAX_LENGTH || nameEn.length > MEMBER_NAME_MAX_LENGTH) {
      return { ok: false, error: 'NAME_TOO_LONG' };
    }
    if (pin.length < 4) return { ok: false, error: 'PIN_TOO_SHORT' };
    if (pin.length > 128) return { ok: false, error: 'PIN_TOO_LONG' };
    if (input.role === 'PI') return { ok: false, error: 'PI_SELF_REGISTRATION_FORBIDDEN' };
    if (!SELF_REGISTRATION_ROLES.includes(input.role)) return { ok: false, error: 'INVALID_ROLE' };

    const email = (input.email || '').trim().toLowerCase();
    if (email && (email.length > 254 || !MEMBER_EMAIL_PATTERN.test(email))) {
      return { ok: false, error: 'INVALID_EMAIL' };
    }
    if (email && rec.data.members.some((member) => member.email.toLowerCase() === email)) {
      return { ok: false, error: 'EMAIL_ALREADY_EXISTS' };
    }

    const role = input.role;
    const accessRole: AccessRole =
      role === 'VISITING_SCHOLAR' ? 'AUDITOR_GUEST' : 'STUDENT_RA';
    const id = `member-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const titleEn =
      role === 'POSTDOC'
        ? 'Postdoctoral Researcher'
        : role === 'SENIOR_PHD'
        ? 'Senior PhD Candidate'
        : role === 'RA'
        ? 'Research Assistant'
        : role === 'VISITING_SCHOLAR'
        ? 'Visiting Scholar'
        : 'PhD Candidate';
    const titleZh =
      role === 'POSTDOC'
        ? '博士后研究员'
        : role === 'SENIOR_PHD'
        ? '高年级博士生'
        : role === 'RA'
        ? '研究助理'
        : role === 'VISITING_SCHOLAR'
        ? '访问学者'
        : '博士研究生';
    const views = sanitizePreferredViews(input.preferredViews);
    const newMember: LabMember = {
      id,
      nameZh: nameZh || nameEn,
      nameEn: nameEn || nameZh,
      role,
      accessRole,
      titleZh,
      titleEn,
      avatar: generateInitialsAvatar(displayName, id),
      email: email || `${id}@labflow.edu`,
      pin: await hashMemberPinAsync(pin),
      sessionVersion: 1,
      preferredViews: views,
      defaultView:
        input.defaultView && views.includes(input.defaultView)
          ? input.defaultView
          : views[0] || 'kanban',
    };

    const nextRevision = rec.revision + 1;
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      data: { ...rec.data, members: [...rec.data.members, newMember] },
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          {
            id: newMember.id,
            name: displayName,
            accessRole,
            isAdmin: false,
          },
          'MEMBER_PIN_SET',
          'member',
          [newMember.id],
          'Member registered from an invite',
          nextRevision
        ),
      ]),
    };
    await writeRecord(updated);
    return {
      ok: true,
      member: toPublicMember(newMember),
      token: signMemberToken(rec.sessionSecret, newMember.id, accessRole, 1),
      revision: nextRevision,
    };
  });
}

export async function getMemberBySession(
  token: string | undefined | null
): Promise<LabMember | null> {
  if (!token) return null;
  return withStoreLock(async () => {
    const rec = await readRecord();
    const payload = verifyMemberToken(token, rec.sessionSecret);
    if (!payload) return null;
    const member = findUniqueMember(rec.data.members, payload.memberId);
    if (!member) return null;
    if ((member.sessionVersion || 0) !== payload.sv) return null;
    return toPublicMember(member);
  });
}

export async function issueMemberTokenForAdmin(
  memberId: string
): Promise<string | null> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const member = findUniqueMember(rec.data.members, memberId);
    if (!member) return null;
    if (member.role !== 'PI' && member.accessRole !== 'ADMIN_PI') return null;
    return signMemberToken(
      rec.sessionSecret,
      member.id,
      member.accessRole || 'ADMIN_PI',
      member.sessionVersion || 0
    );
  });
}

export async function resetMemberPinAsAdmin(
  memberId: string,
  newPin: string
): Promise<{ ok: boolean; error?: string; revision?: number }> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const target = findUniqueMember(rec.data.members, memberId);
    if (!target) return { ok: false, error: 'MEMBER_NOT_FOUND' };
    const cleanPin = newPin.trim();
    if (cleanPin.length < 4) return { ok: false, error: 'PIN_TOO_SHORT' };
    if (cleanPin.length > 128) return { ok: false, error: 'PIN_TOO_LONG' };
    const pinHash = await hashMemberPinAsync(cleanPin);

    const nextRevision = rec.revision + 1;
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      data: {
        ...rec.data,
        members: rec.data.members.map((member) =>
          member.id === memberId
            ? {
                ...member,
                pin: pinHash,
                sessionVersion: (member.sessionVersion || 0) + 1,
              }
            : member
        ),
      },
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          { id: 'admin', name: 'Admin', accessRole: 'ADMIN_PI', isAdmin: true },
          'MEMBER_PIN_RESET',
          'member',
          [target.id],
          'Admin reset member PIN',
          nextRevision
        ),
      ]),
    };
    await writeRecord(updated);
    return { ok: true, revision: nextRevision };
  });
}

export async function changeMemberPin(
  memberId: string,
  currentPin: string,
  nextPin: string
): Promise<{ ok: boolean; error?: string; revision?: number; token?: string }> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const target = findUniqueMember(rec.data.members, memberId);
    if (!target) return { ok: false, error: 'MEMBER_NOT_FOUND' };
    if (currentPin.length > 128 || nextPin.length > 128) {
      return { ok: false, error: 'PIN_TOO_LONG' };
    }
    if (target.pin && !(await verifyMemberPinAsync(currentPin, target.pin))) {
      return { ok: false, error: 'INVALID_PIN' };
    }
    const cleanNext = nextPin.trim();
    if (cleanNext.length < 4) return { ok: false, error: 'PIN_TOO_SHORT' };
    const nextHash = await hashMemberPinAsync(cleanNext);

    const nextRevision = rec.revision + 1;
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      data: {
        ...rec.data,
        members: rec.data.members.map((member) =>
          member.id === memberId
            ? {
                ...member,
                pin: nextHash,
                sessionVersion: (member.sessionVersion || 0) + 1,
              }
            : member
        ),
      },
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          {
            id: target.id,
            name: target.nameEn || target.nameZh,
            accessRole: target.accessRole || 'STUDENT_RA',
            isAdmin: false,
          },
          'MEMBER_PIN_CHANGE',
          'member',
          [target.id],
          'Member PIN changed',
          nextRevision
        ),
      ]),
    };
    await writeRecord(updated);
    return {
      ok: true,
      revision: nextRevision,
      token: signMemberToken(
        rec.sessionSecret,
        target.id,
        target.accessRole || 'STUDENT_RA',
        (target.sessionVersion || 0) + 1
      ),
    };
  });
}

export async function getAuditEvents(limit = 100): Promise<AuditEvent[]> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const cap = Math.min(2000, Math.max(1, limit));
    return rec.auditLog.slice(-cap).reverse();
  });
}

export async function revokeMemberSessions(memberId: string): Promise<void> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const target = findUniqueMember(rec.data.members, memberId);
    if (!target) return;
    const nextRevision = rec.revision + 1;
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      data: {
        ...rec.data,
        members: rec.data.members.map((member) =>
          member.id === memberId
            ? { ...member, sessionVersion: (member.sessionVersion || 0) + 1 }
            : member
        ),
      },
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          {
            id: target.id,
            name: target.nameEn || target.nameZh,
            accessRole: target.accessRole || 'STUDENT_RA',
            isAdmin: false,
          },
          'MEMBER_LOGOUT',
          'member',
          [target.id],
          'Member signed out / sessions revoked',
          nextRevision
        ),
      ]),
    };
    await writeRecord(updated);
  });
}

export async function authenticateAdminPassword(
  password: string
): Promise<{ valid: boolean; token?: string }> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    if (!(await verifyPasswordAsync(password, rec.adminPasswordHash))) {
      return { valid: false };
    }
    return {
      valid: true,
      token: signAdminToken(
        rec.sessionSecret,
        undefined,
        rec.adminSessionVersion || 0
      ),
    };
  });
}

export async function isAdminSessionValid(token?: string | null): Promise<boolean> {
  if (!token) return false;
  return withStoreLock(async () => {
    const rec = await readRecord();
    return verifyAdminToken(token, rec.sessionSecret, rec.adminSessionVersion || 0);
  });
}

/**
 * Invalidates every issued admin token without rotating the member signing key.
 * Used by logout so a copied cookie cannot be replayed for the rest of its TTL.
 */
export async function revokeAdminSessions(): Promise<void> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      adminSessionVersion: (rec.adminSessionVersion || 0) + 1,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          { id: 'admin', name: 'Admin', accessRole: 'ADMIN_PI', isAdmin: true },
          'ADMIN_LOGOUT',
          'workspace',
          [],
          'Admin session token revoked',
          rec.revision
        ),
      ]),
    };
    await writeRecord(updated);
  });
}

export async function changeAdminPassword(newPassword: string): Promise<void> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const nextRevision = rec.revision + 1;
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      adminPasswordHash: hashPassword(newPassword),
      // Rotate the signing key so existing admin/member cookies cannot survive
      // a password change.
      sessionSecret: generateSessionSecret(),
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          { id: 'admin', name: 'Admin', accessRole: 'ADMIN_PI', isAdmin: true },
          'ADMIN_PASSWORD_CHANGE',
          'workspace',
          [],
          'Admin password changed; sessions rotated',
          nextRevision
        ),
      ]),
    };
    await writeRecord(updated);
  });
}

/**
 * Appends security events (lockouts, invites, unlocks) without bumping the
 * workspace revision: nothing in LabWorkspaceData changed, so clients must not
 * see a spurious conflict.
 */
export async function appendSecurityAuditEvent(
  actor: { id: string; name: string; accessRole: string; isAdmin: boolean },
  action: AuditEvent['action'],
  entityIds: string[],
  summary: string
): Promise<void> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    await writeRecord({
      ...rec,
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(actor, action, 'member', entityIds, summary, rec.revision),
      ]),
    });
  });
}

export interface SecurityContact {
  id: string;
  name: string;
  email: string;
  accessRole: AccessRole;
}

/** Members who should hear about security events: the PI and lab system admins. */
export async function getSecurityContacts(): Promise<SecurityContact[]> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    return rec.data.members
      .map((member) => ({ member, accessRole: deriveAccessRole(member) }))
      .filter(({ accessRole }) => accessRole === 'ADMIN_PI' || accessRole === 'SYS_ADMIN')
      .map(({ member, accessRole }) => ({
        id: member.id,
        name: member.nameEn || member.nameZh || member.id,
        email: (member.email || '').trim(),
        accessRole,
      }));
  });
}

export async function findMemberSummary(
  memberId: string
): Promise<{ id: string; name: string; accessRole: AccessRole } | null> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const member = findUniqueMember(rec.data.members, memberId);
    if (!member) return null;
    return {
      id: member.id,
      name: member.nameEn || member.nameZh || member.id,
      accessRole: deriveAccessRole(member),
    };
  });
}

export async function isEmailRegistered(email: string): Promise<boolean> {
  const needle = email.trim().toLowerCase();
  return withStoreLock(async () => {
    const rec = await readRecord();
    return rec.data.members.some((member) => (member.email || '').toLowerCase() === needle);
  });
}
