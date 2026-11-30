import { NextRequest, NextResponse } from 'next/server';
import { getRequestActor } from '@/lib/session';
import { ADMIN_GUARD_KEY, listLoginGuards, unlockLogin } from '@/lib/loginGuard';
import { findMemberSummary } from '@/lib/store';
import { forbiddenOriginResponse, isSameOriginRequest } from '@/lib/requestSecurity';
import { deriveAccessRole } from '@/utils/rbac';

export const dynamic = 'force-dynamic';

const forbidden = () =>
  NextResponse.json({ error: 'Lab manager session required' }, { status: 403 });

/** Login lockout status for the Members settings tab. */
export async function GET(req: NextRequest) {
  const actor = await getRequestActor(req);
  if (!actor.isAdmin && deriveAccessRole(actor.member || undefined) !== 'SYS_ADMIN') {
    return forbidden();
  }
  const guards = await listLoginGuards();
  return NextResponse.json(
    { guards: actor.isAdmin ? guards : guards.filter((guard) => guard.key !== ADMIN_GUARD_KEY) },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

/** Clears a lock. System admins may not unlock the PI or other admins. */
export async function DELETE(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const actor = await getRequestActor(req);
  if (!actor.isAdmin && deriveAccessRole(actor.member || undefined) !== 'SYS_ADMIN') {
    return forbidden();
  }
  const body = (await req.json().catch(() => null)) as { memberId?: string } | null;
  const key = body && typeof body.memberId === 'string' ? body.memberId : '';
  if (!key) return NextResponse.json({ error: 'memberId is required' }, { status: 400 });

  if (!actor.isAdmin) {
    const target = key === ADMIN_GUARD_KEY ? null : await findMemberSummary(key);
    if (!target || target.accessRole === 'ADMIN_PI' || target.accessRole === 'SYS_ADMIN') {
      return forbidden();
    }
  }
  const auditActor = {
    id: actor.member?.id || 'admin',
    name: actor.member ? actor.member.nameEn || actor.member.nameZh : 'Admin',
    accessRole: actor.member ? deriveAccessRole(actor.member) : 'ADMIN_PI',
    isAdmin: actor.isAdmin,
  };
  const cleared = await unlockLogin(key, auditActor);
  return NextResponse.json({ ok: true, cleared });
}
