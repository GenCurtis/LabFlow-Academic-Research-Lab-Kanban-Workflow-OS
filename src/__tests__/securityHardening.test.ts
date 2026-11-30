import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/securityAlerts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/securityAlerts')>();
  return { ...actual, alertSecurityContacts: vi.fn(async () => ({ sent: true, recipients: 1 })) };
});

import { alertSecurityContacts } from '@/lib/securityAlerts';
import { GET as previewInviteRoute } from '@/app/api/auth/invite/route';
import {
  DELETE as revokeInviteRoute,
  GET as listInvitesRoute,
  POST as createInviteRoute,
  PUT as reissueInviteRoute,
} from '@/app/api/auth/invites/route';
import { POST as registerRoute } from '@/app/api/auth/register/route';
import { POST as memberLoginRoute } from '@/app/api/auth/member/route';
import { DELETE as adminLogoutRoute, POST as adminLoginRoute } from '@/app/api/auth/admin/route';
import { DELETE as unlockRoute, GET as listLocksRoute } from '@/app/api/auth/member/lock/route';
import { GET as digestGetRoute } from '@/app/api/notifications/digest/route';
import {
  authenticateAdminPassword,
  authenticateMemberPin,
  getAuditEvents,
  getDefaultWorkspaceData,
  getMemberBySession,
  getPublicWorkspaceState,
  resetMemberPinAsAdmin,
  saveWorkspaceData,
} from '@/lib/store';
import { readRecord } from '@/lib/storeCore';
import { createInvite, deliverInvite } from '@/lib/memberInvites';
import { readSecurityState, writeSecurityState } from '@/lib/securityStore';
import {
  ADMIN_LOCKOUT_POLICY,
  clearLoginGuard,
  lockDurationMs,
  MEMBER_LOCKOUT_POLICY,
} from '@/lib/loginGuard';
import { getClientIp, getRequestOrigin, isSameOriginRequest } from '@/lib/requestSecurity';
import { actorFromMember, authorizeWorkspaceMutation } from '@/lib/authz';
import { hashMemberPinAsync, verifyMemberPin, verifyMemberPinAsync } from '@/lib/pinHash';
import { buildIcsCalendar } from '@/utils/ical';
import type { LabMember, LabWorkspaceData } from '@/types';

const BASE = 'http://localhost:3000';
const ISSUER = { id: 'admin', name: 'Admin', accessRole: 'ADMIN_PI', isAdmin: true };

function request(
  url: string,
  method: string,
  body?: unknown,
  cookie?: string,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(`${BASE}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function tokenFromLink(link: string): string {
  return new URL(link).searchParams.get('invite') || '';
}

describe('security hardening: invites, lockout, request checks, authz', () => {
  let tempDir = '';
  let adminCookie = '';
  const prevDataDir = process.env.LABFLOW_DATA_DIR;
  const prevDatabaseUrl = process.env.DATABASE_URL;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'labflow-hardening-'));
    process.env.LABFLOW_DATA_DIR = tempDir;
    delete process.env.DATABASE_URL;
    const admin = await authenticateAdminPassword('admin888');
    adminCookie = `labflow_admin_session=${admin.token}`;
  });

  afterAll(async () => {
    if (prevDataDir !== undefined) process.env.LABFLOW_DATA_DIR = prevDataDir;
    else delete process.env.LABFLOW_DATA_DIR;
    if (prevDatabaseUrl !== undefined) process.env.DATABASE_URL = prevDatabaseUrl;
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.mocked(alertSecurityContacts).mockClear();
  });

  describe('invite-only registration', () => {
    it('emails a prefilled single-use link and registers with the invite role and email', async () => {
      const created = await createInviteRoute(
        request('/api/auth/invites', 'POST', {
          email: 'New.Student@Uni.edu',
          nameZh: '新同学',
          nameEn: 'New Student',
          role: 'RA',
          expiresInDays: 7,
        }, adminCookie)
      );
      expect(created.status).toBe(200);
      const body = (await created.json()) as { delivery: { delivered: boolean; link?: string } };
      // No mail transport in tests: the issuing manager gets the link once.
      expect(body.delivery.delivered).toBe(false);
      const token = tokenFromLink(body.delivery.link || '');
      expect(token.length).toBeGreaterThan(30);

      const listing = await listInvitesRoute(
        new NextRequest(`${BASE}/api/auth/invites`, { headers: { Cookie: adminCookie } })
      );
      const listingText = JSON.stringify(await listing.json());
      expect(listingText).not.toContain(token);
      expect(listingText).not.toContain('tokenHash');

      const preview = await previewInviteRoute(
        new NextRequest(`${BASE}/api/auth/invite`, { headers: { 'x-invite-token': token } })
      );
      expect(preview.status).toBe(200);
      const previewBody = (await preview.json()) as { invite: Record<string, string> };
      expect(previewBody.invite).toMatchObject({
        email: 'new.student@uni.edu',
        nameZh: '新同学',
        nameEn: 'New Student',
        role: 'RA',
      });

      // Role and email in the body are ignored; the invite decides them.
      const registered = await registerRoute(
        request('/api/auth/register', 'POST', {
          inviteToken: token,
          nameZh: '新同学',
          nameEn: 'New Student',
          pin: '5678',
          role: 'PI',
          email: 'attacker@evil.example',
        })
      );
      expect(registered.status).toBe(200);
      const member = ((await registered.json()) as { member: LabMember }).member;
      expect(member.role).toBe('RA');
      expect(member.accessRole).toBe('STUDENT_RA');
      expect(registered.headers.get('set-cookie')).toContain('labflow_member_session=');
      const stored = (await readRecord()).data.members.find((item) => item.id === member.id);
      expect(stored?.email).toBe('new.student@uni.edu');

      const reused = await registerRoute(
        request('/api/auth/register', 'POST', { inviteToken: token, nameZh: 'x', nameEn: 'x', pin: '9999' })
      );
      expect(reused.status).toBe(410);
      expect(((await reused.json()) as { error: string }).error).toBe('INVITE_USED');
    });

    it('refuses registration without a valid invite', async () => {
      const missing = await registerRoute(
        request('/api/auth/register', 'POST', { nameZh: 'x', nameEn: 'x', role: 'RA', pin: '1234' })
      );
      expect(missing.status).toBe(403);
      expect(((await missing.json()) as { error: string }).error).toBe('INVITE_REQUIRED');

      const forged = await registerRoute(
        request('/api/auth/register', 'POST', {
          inviteToken: 'A'.repeat(43),
          nameZh: 'x',
          nameEn: 'x',
          pin: '1234',
        })
      );
      expect(forged.status).toBe(404);
    });

    it('re-issuing rotates the link and revoking kills it', async () => {
      const created = await createInvite({ email: 'rotate@uni.edu', role: 'PHD_CANDIDATE' }, ISSUER);
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const oldToken = created.token;

      const reissued = await reissueInviteRoute(
        request('/api/auth/invites', 'PUT', { id: created.invite.id }, adminCookie)
      );
      expect(reissued.status).toBe(200);
      const newToken = tokenFromLink(
        ((await reissued.json()) as { delivery: { link: string } }).delivery.link
      );
      expect(newToken).not.toBe(oldToken);

      const preview = (token: string) =>
        previewInviteRoute(new NextRequest(`${BASE}/api/auth/invite`, { headers: { 'x-invite-token': token } }));
      expect((await preview(oldToken)).status).toBe(404);
      expect((await preview(newToken)).status).toBe(200);

      const revoked = await revokeInviteRoute(
        request('/api/auth/invites', 'DELETE', { id: created.invite.id }, adminCookie)
      );
      expect(revoked.status).toBe(200);
      const afterRevoke = await preview(newToken);
      expect(afterRevoke.status).toBe(410);
      expect(((await afterRevoke.json()) as { error: string }).error).toBe('INVITE_REVOKED');
    });

    it('expired invites cannot register', async () => {
      const created = await createInvite({ email: 'late@uni.edu', role: 'RA' }, ISSUER);
      if (!created.ok) throw new Error(created.error);
      const state = await readSecurityState();
      const record = state.invites.find((invite) => invite.id === created.invite.id);
      if (!record) throw new Error('invite not stored');
      record.expiresAt = new Date(Date.now() - 1000).toISOString();
      await writeSecurityState(state);

      const result = await registerRoute(
        request('/api/auth/register', 'POST', { inviteToken: created.token, nameZh: 'x', nameEn: 'x', pin: '1234' })
      );
      expect(result.status).toBe(410);
      expect(((await result.json()) as { error: string }).error).toBe('INVITE_EXPIRED');
    });

    it('only lab managers can issue invites, and not for existing members', async () => {
      await resetMemberPinAsAdmin('member-student2', '2468');
      const student = await authenticateMemberPin('member-student2', '2468');
      const asStudent = await createInviteRoute(
        request('/api/auth/invites', 'POST', { email: 'x@uni.edu', role: 'RA' }, `labflow_member_session=${student.token}`)
      );
      expect(asStudent.status).toBe(403);
      const anonymous = await createInviteRoute(request('/api/auth/invites', 'POST', { email: 'x@uni.edu', role: 'RA' }));
      expect(anonymous.status).toBe(403);

      const existing = (await readRecord()).data.members.find((m) => m.id === 'member-student1');
      const duplicate = await createInviteRoute(
        request('/api/auth/invites', 'POST', { email: existing?.email, role: 'RA' }, adminCookie)
      );
      expect(duplicate.status).toBe(409);

      const elevated = await createInviteRoute(
        request('/api/auth/invites', 'POST', { email: 'pi2@uni.edu', role: 'PI' }, adminCookie)
      );
      expect(elevated.status).toBe(400);
    });

    it('sends the invite by email when a transport is configured', async () => {
      const created = await createInvite({ email: 'mail@uni.edu', nameEn: 'Mail <b>Test</b>', role: 'RA' }, ISSUER);
      if (!created.ok) throw new Error(created.error);
      const send = vi.fn(async () => ({ sent: true, statusCode: 250 }));
      const delivery = await deliverInvite(created.invite, created.token, BASE, send);
      expect(delivery).toEqual({ delivered: true });
      expect(send).toHaveBeenCalledTimes(1);
      const message = (send.mock.calls[0] as unknown as [{ to: string[]; text: string; html: string }])[0];
      expect(message.to).toEqual(['mail@uni.edu']);
      expect(message.text).toContain(`/?invite=${created.token}`);
      expect(message.html).not.toContain('<b>Test</b>');
    });
  });

  describe('login lockout', () => {
    it('locks after five wrong PINs, alerts admins, and an admin can unlock', async () => {
      await resetMemberPinAsAdmin('member-student1', '1357');
      const login = (pin: string) =>
        memberLoginRoute(request('/api/auth/member', 'POST', { memberId: 'member-student1', pin }));

      for (let attempt = 1; attempt < MEMBER_LOCKOUT_POLICY.maxFailures; attempt += 1) {
        const res = await login('0000');
        expect(res.status).toBe(401);
        expect(((await res.json()) as { failuresRemaining: number }).failuresRemaining).toBe(
          MEMBER_LOCKOUT_POLICY.maxFailures - attempt
        );
      }
      const locking = await login('0000');
      expect(locking.status).toBe(423);
      expect(locking.headers.get('retry-after')).toBe(String(MEMBER_LOCKOUT_POLICY.baseLockMs / 1000));
      // Even the right PIN is refused while locked.
      expect((await login('1357')).status).toBe(423);

      expect(alertSecurityContacts).toHaveBeenCalledTimes(1);
      const audit = await getAuditEvents(50);
      expect(
        audit.some((event) => event.action === 'MEMBER_LOCKED' && event.entityIds.includes('member-student1'))
      ).toBe(true);

      const locks = await listLocksRoute(
        new NextRequest(`${BASE}/api/auth/member/lock`, { headers: { Cookie: adminCookie } })
      );
      const guards = ((await locks.json()) as { guards: Array<{ key: string; locked: boolean }> }).guards;
      expect(guards.find((guard) => guard.key === 'member-student1')?.locked).toBe(true);

      const unlocked = await unlockRoute(
        request('/api/auth/member/lock', 'DELETE', { memberId: 'member-student1' }, adminCookie)
      );
      expect(unlocked.status).toBe(200);
      expect((await login('1357')).status).toBe(200);
      const fresh = await login('0000');
      expect(((await fresh.json()) as { failuresRemaining: number }).failuresRemaining).toBe(
        MEMBER_LOCKOUT_POLICY.maxFailures - 1
      );
      await clearLoginGuard('member-student1');
    });

    it('does not let ordinary members see or clear lockouts', async () => {
      const student = await authenticateMemberPin('member-student2', '2468');
      const cookie = `labflow_member_session=${student.token}`;
      expect((await listLocksRoute(new NextRequest(`${BASE}/api/auth/member/lock`, { headers: { Cookie: cookie } }))).status).toBe(403);
      expect((await unlockRoute(request('/api/auth/member/lock', 'DELETE', { memberId: 'member-student1' }, cookie))).status).toBe(403);
    });

    it('backs off exponentially and caps the lock', () => {
      expect(lockDurationMs(MEMBER_LOCKOUT_POLICY, 1)).toBe(15 * 60_000);
      expect(lockDurationMs(MEMBER_LOCKOUT_POLICY, 2)).toBe(30 * 60_000);
      expect(lockDurationMs(MEMBER_LOCKOUT_POLICY, 20)).toBe(24 * 60 * 60_000);
      expect(lockDurationMs(ADMIN_LOCKOUT_POLICY, 20)).toBe(60 * 60_000);
    });

    it('locks the admin password after repeated failures', async () => {
      for (let attempt = 1; attempt < ADMIN_LOCKOUT_POLICY.maxFailures; attempt += 1) {
        expect((await adminLoginRoute(request('/api/auth/admin', 'POST', { password: 'wrong' }))).status).toBe(401);
      }
      expect((await adminLoginRoute(request('/api/auth/admin', 'POST', { password: 'wrong' }))).status).toBe(423);
      expect((await adminLoginRoute(request('/api/auth/admin', 'POST', { password: 'admin888' }))).status).toBe(423);
      expect(alertSecurityContacts).toHaveBeenCalledTimes(1);
      await clearLoginGuard('__admin__');
      expect((await adminLoginRoute(request('/api/auth/admin', 'POST', { password: 'admin888' }))).status).toBe(200);
    });
  });

  describe('admin lock keeps member sessions separate', () => {
    it('locking admin keeps an ordinary member signed in', async () => {
      const student = await authenticateMemberPin('member-student2', '2468');
      const res = await adminLogoutRoute(
        request('/api/auth/admin', 'DELETE', undefined, `${adminCookie}; labflow_member_session=${student.token}`)
      );
      expect(((await res.json()) as { memberSignedOut: boolean }).memberSignedOut).toBe(false);
      expect(await getMemberBySession(student.token)).not.toBeNull();
      const admin = await authenticateAdminPassword('admin888');
      adminCookie = `labflow_admin_session=${admin.token}`;
    });

    it('locking admin ends the PI session, which rides on the admin password', async () => {
      const login = await adminLoginRoute(request('/api/auth/admin', 'POST', { password: 'admin888', memberId: 'member-pi' }));
      const cookies = login.headers.get('set-cookie') || '';
      const piToken = /labflow_member_session=([^;]+)/.exec(cookies)?.[1] || '';
      const adminToken = /labflow_admin_session=([^;]+)/.exec(cookies)?.[1] || '';
      expect(await getMemberBySession(piToken)).not.toBeNull();
      const res = await adminLogoutRoute(
        request('/api/auth/admin', 'DELETE', undefined, `labflow_admin_session=${adminToken}; labflow_member_session=${piToken}`)
      );
      expect(((await res.json()) as { memberSignedOut: boolean }).memberSignedOut).toBe(true);
      expect(await getMemberBySession(piToken)).toBeNull();
      const admin = await authenticateAdminPassword('admin888');
      adminCookie = `labflow_admin_session=${admin.token}`;
    });
  });

  describe('request security', () => {
    it('keys rate limits on the proxy-appended address, not the client-supplied one', () => {
      const prevTrust = process.env.LABFLOW_TRUST_PROXY;
      const prevHops = process.env.LABFLOW_TRUSTED_PROXY_HOPS;
      process.env.LABFLOW_TRUST_PROXY = '1';
      try {
        const req = new NextRequest(`${BASE}/`, { headers: { 'x-forwarded-for': '6.6.6.6, 10.0.0.5' } });
        delete process.env.LABFLOW_TRUSTED_PROXY_HOPS;
        expect(getClientIp(req)).toBe('10.0.0.5');
        process.env.LABFLOW_TRUSTED_PROXY_HOPS = '2';
        expect(getClientIp(req)).toBe('6.6.6.6');
      } finally {
        if (prevTrust === undefined) delete process.env.LABFLOW_TRUST_PROXY;
        else process.env.LABFLOW_TRUST_PROXY = prevTrust;
        if (prevHops === undefined) delete process.env.LABFLOW_TRUSTED_PROXY_HOPS;
        else process.env.LABFLOW_TRUSTED_PROXY_HOPS = prevHops;
      }
    });

    it('rejects cross-site browser requests even when Origin and Referer are stripped', () => {
      const withSite = (site?: string) =>
        isSameOriginRequest(new NextRequest(`${BASE}/api/x`, { headers: site ? { 'sec-fetch-site': site } : {} }));
      expect(withSite('cross-site')).toBe(false);
      expect(withSite('same-site')).toBe(false);
      expect(withSite('same-origin')).toBe(true);
      expect(withSite('none')).toBe(true);
      expect(withSite()).toBe(true);
    });

    it('judges same-origin by the host the browser used, not the address the server bound to', () => {
      // Standalone/Docker builds see every request as http://0.0.0.0:3000.
      const bound = (headers: Record<string, string>) =>
        new NextRequest('http://0.0.0.0:3000/api/x', { headers });
      expect(
        isSameOriginRequest(bound({ host: 'lab.example.edu', origin: 'https://lab.example.edu', 'sec-fetch-site': 'same-origin' }))
      ).toBe(true);
      expect(isSameOriginRequest(bound({ host: 'lab.example.edu', origin: 'https://evil.example' }))).toBe(false);
      expect(getRequestOrigin(bound({ host: 'lab.example.edu' }))).toBe('http://lab.example.edu');

      const proxied = {
        host: 'labflow:3000',
        'x-forwarded-host': 'lab.example.edu',
        'x-forwarded-proto': 'https',
        origin: 'https://lab.example.edu',
      };
      const prevTrust = process.env.LABFLOW_TRUST_PROXY;
      try {
        delete process.env.LABFLOW_TRUST_PROXY;
        expect(isSameOriginRequest(bound(proxied))).toBe(false);
        process.env.LABFLOW_TRUST_PROXY = '1';
        expect(isSameOriginRequest(bound(proxied))).toBe(true);
        expect(getRequestOrigin(bound(proxied))).toBe('https://lab.example.edu');
      } finally {
        if (prevTrust === undefined) delete process.env.LABFLOW_TRUST_PROXY;
        else process.env.LABFLOW_TRUST_PROXY = prevTrust;
      }
    });

    it('never sends the digest from a GET carrying an admin cookie or a query-string secret', async () => {
      const prevSecret = process.env.CRON_SECRET;
      process.env.CRON_SECRET = 'cron-test-secret';
      try {
        const viaCookie = await digestGetRoute(
          new NextRequest(`${BASE}/api/notifications/digest`, { headers: { Cookie: adminCookie } })
        );
        expect(viaCookie.status).toBe(401);
        const viaQuery = await digestGetRoute(
          new NextRequest(`${BASE}/api/notifications/digest?secret=cron-test-secret`)
        );
        expect(viaQuery.status).toBe(401);
      } finally {
        if (prevSecret === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = prevSecret;
      }
    });
  });

  describe('workspace authorization and server-managed fields', () => {
    const base = getDefaultWorkspaceData();
    const clone = (): LabWorkspaceData => structuredClone(base);
    const actor = (id: string, overrides: Partial<LabMember> = {}) =>
      actorFromMember({ ...(base.members.find((m) => m.id === id) as LabMember), ...overrides }, false);

    it('guest accounts cannot claim lab resources', () => {
      const next = clone();
      const resource = next.resources.find((item) => item.id === 'res-eq-01');
      if (!resource) throw new Error('seed resource missing');
      resource.status = 'OCCUPIED';
      resource.currentUserId = 'member-visiting1';
      resource.remainingHours = 720;
      next.resourceMovements = [
        ...(next.resourceMovements || []),
        {
          id: 'mv-guest',
          resourceId: 'res-eq-01',
          type: 'CLAIM',
          actorId: 'member-visiting1',
          actorName: 'Visiting 1',
          hoursDelta: 720,
          at: new Date().toISOString(),
        } as NonNullable<LabWorkspaceData['resourceMovements']>[number],
      ];
      const result = authorizeWorkspaceMutation(base, next, actor('member-visiting1'));
      expect(result.ok).toBe(false);
      expect(result.error).toContain('guest accounts');
    });

    it('validates self-service profile edits like registration does', () => {
      const edit = (patch: Partial<LabMember>) => {
        const next = clone();
        next.members = next.members.map((m) => (m.id === 'member-student1' ? { ...m, ...patch } : m));
        return authorizeWorkspaceMutation(base, next, actor('member-student1'));
      };
      expect(edit({ avatar: 'https://tracker.example/pixel.gif' }).ok).toBe(false);
      expect(edit({ email: 'not-an-email' }).ok).toBe(false);
      const otherEmail = base.members.find((m) => m.id === 'member-student2')?.email;
      expect(edit({ email: otherEmail }).ok).toBe(false);
      expect(edit({ nameEn: 'x'.repeat(81) }).ok).toBe(false);
      expect(edit({ nameEn: 'Student One', avatar: 'data:image/png;base64,AAAA' }).ok).toBe(true);
    });

    it('accepted weekly todos are read-only to their owner', () => {
      const editTodo = (patch: Record<string, unknown>) => {
        const next = clone();
        next.weeklyTodos = (next.weeklyTodos || []).map((todo) =>
          todo.id === 'todo-demo-2' ? { ...todo, ...patch } : todo
        );
        return authorizeWorkspaceMutation(base, next, actor('member-student2'));
      };
      expect(base.weeklyTodos?.find((todo) => todo.id === 'todo-demo-2')?.acceptanceStatus).toBe('ACCEPTED');
      expect(editTodo({ title: 'Rewritten after sign-off' }).ok).toBe(false);
      expect(editTodo({ done: false, acceptanceStatus: 'PENDING' }).ok).toBe(false);
    });

    it('system admins cannot delete a legacy PI record that lacks accessRole', () => {
      const current = clone();
      current.members = current.members.map((m) => {
        if (m.id === 'member-pi') {
          const legacy = { ...m };
          delete legacy.accessRole;
          return legacy;
        }
        return m.id === 'member-postdoc' ? { ...m, accessRole: 'SYS_ADMIN' } : m;
      });
      const next = structuredClone(current);
      next.members = next.members.filter((m) => m.id !== 'member-pi');
      const sysAdmin = actorFromMember(current.members.find((m) => m.id === 'member-postdoc') as LabMember, false);
      expect(authorizeWorkspaceMutation(current, next, sysAdmin).ok).toBe(false);
    });

    it('admin snapshots cannot plant PIN hashes or session versions on new members', async () => {
      const state = await getPublicWorkspaceState();
      const planted: LabMember = {
        ...(state.data.members[0] as LabMember),
        id: 'member-planted',
        email: 'planted@uni.edu',
        accessRole: 'STUDENT_RA',
        role: 'RA',
        pin: await hashMemberPinAsync('1111'),
        sessionVersion: 99,
      };
      const next = { ...state.data, members: [...state.data.members, planted] };
      const saved = await saveWorkspaceData(next, state.revision, ISSUER);
      expect(saved.conflict).toBe(false);
      const stored = (await readRecord()).data.members.find((m) => m.id === 'member-planted');
      expect(stored?.pin).toBeUndefined();
      expect(stored?.sessionVersion).toBeUndefined();
      expect((await authenticateMemberPin('member-planted', '1111')).error).toBe('ADMIN_PIN_RESET_REQUIRED');
    });

    it('keeps createdAt server-side and only moves updatedAt on real changes', async () => {
      const state = await getPublicWorkspaceState();
      const original = state.data.tasks[0];
      const future = new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString();
      const touched = {
        ...state.data,
        tasks: state.data.tasks.map((task, index) =>
          index === 0 ? { ...task, createdAt: '1999-01-01T00:00:00.000Z', updatedAt: future } : task
        ),
      };
      const first = await saveWorkspaceData(touched, state.revision, ISSUER);
      const afterTouch = (await readRecord()).data.tasks.find((task) => task.id === original.id);
      expect(afterTouch?.createdAt).toBe(original.createdAt);
      expect(afterTouch?.updatedAt).toBe(original.updatedAt);

      const edited = {
        ...touched,
        tasks: touched.tasks.map((task, index) => (index === 0 ? { ...task, title: `${task.title} (edited)` } : task)),
      };
      await saveWorkspaceData(edited, first.revision, ISSUER);
      const afterEdit = (await readRecord()).data.tasks.find((task) => task.id === original.id);
      expect(afterEdit?.createdAt).toBe(original.createdAt);
      expect(Date.parse(afterEdit?.updatedAt || '')).toBeLessThanOrEqual(Date.now() + 1000);
    });
  });

  describe('primitives', () => {
    it('async scrypt hashes verify and stay compatible with the sync verifier', async () => {
      const hash = await hashMemberPinAsync('2468');
      expect(await verifyMemberPinAsync('2468', hash)).toBe(true);
      expect(await verifyMemberPinAsync('2469', hash)).toBe(false);
      expect(verifyMemberPin('2468', hash)).toBe(true);
    });

    it('escapes a lone carriage return in ICS text', () => {
      const ics = buildIcsCalendar([{ uid: 'u1', date: '2026-12-01', title: 'A\rDTSTART:19990101' }]);
      expect(ics).toContain('A\\nDTSTART:19990101');
      expect(ics.split('\r\n').some((line) => line.startsWith('DTSTART:1999'))).toBe(false);
    });
  });
});
