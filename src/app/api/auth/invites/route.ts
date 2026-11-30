import { NextRequest, NextResponse } from 'next/server';
import type { LabMember } from '@/types';
import { getRequestActor, type RequestActor } from '@/lib/session';
import {
  createInvite,
  deliverInvite,
  listInvites,
  reissueInvite,
  revokeInvite,
  type InviteIssuer,
} from '@/lib/memberInvites';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getRequestOrigin,
  isSameOriginRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';
import { deriveAccessRole } from '@/utils/rbac';

export const dynamic = 'force-dynamic';

/** Invites create accounts, so they follow the member-creation rule: admin session or lab system admin. */
function issuerOf(actor: RequestActor): InviteIssuer {
  return {
    id: actor.member?.id || 'admin',
    name: actor.member ? actor.member.nameEn || actor.member.nameZh : 'Admin',
    accessRole: actor.member ? deriveAccessRole(actor.member) : 'ADMIN_PI',
    isAdmin: actor.isAdmin,
  };
}

const forbidden = () =>
  NextResponse.json({ error: 'Lab manager session required' }, { status: 403 });

function statusFor(error?: string): number {
  if (error === 'INVITE_NOT_FOUND') return 404;
  if (error === 'EMAIL_ALREADY_EXISTS' || error === 'INVITE_USED') return 409;
  return 400;
}

export async function GET(req: NextRequest) {
  const actor = await getRequestActor(req);
  if (!actor.isAdmin && deriveAccessRole(actor.member || undefined) !== 'SYS_ADMIN') {
    return forbidden();
  }
  return NextResponse.json({ invites: await listInvites() });
}

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const actor = await getRequestActor(req);
  if (!actor.isAdmin && deriveAccessRole(actor.member || undefined) !== 'SYS_ADMIN') {
    return forbidden();
  }
  const issuer = issuerOf(actor);
  const limit = checkRateLimit(`invite-issue:${issuer.id}`, 30, 60 * 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  const body = (await req.json().catch(() => null)) as {
    email?: string;
    nameZh?: string;
    nameEn?: string;
    role?: LabMember['role'];
    expiresInDays?: number;
  } | null;
  if (!body || typeof body.email !== 'string' || typeof body.role !== 'string') {
    return NextResponse.json({ error: 'email and role are required' }, { status: 400 });
  }
  const created = await createInvite(
    {
      email: body.email,
      nameZh: body.nameZh,
      nameEn: body.nameEn,
      role: body.role,
      expiresInDays: body.expiresInDays,
    },
    issuer
  );
  if (!created.ok) {
    return NextResponse.json({ ok: false, error: created.error }, { status: statusFor(created.error) });
  }
  const delivery = await deliverInvite(created.invite, created.token, getRequestOrigin(req));
  return NextResponse.json({ ok: true, invite: created.invite, delivery });
}

/** Re-send: rotates the token so any earlier link stops working. */
export async function PUT(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const actor = await getRequestActor(req);
  if (!actor.isAdmin && deriveAccessRole(actor.member || undefined) !== 'SYS_ADMIN') {
    return forbidden();
  }
  const issuer = issuerOf(actor);
  const limit = checkRateLimit(`invite-issue:${issuer.id}`, 30, 60 * 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  const body = (await req.json().catch(() => null)) as { id?: string; expiresInDays?: number } | null;
  if (!body || typeof body.id !== 'string') {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }
  const reissued = await reissueInvite(body.id, issuer, body.expiresInDays);
  if (!reissued.ok) {
    return NextResponse.json({ ok: false, error: reissued.error }, { status: statusFor(reissued.error) });
  }
  const delivery = await deliverInvite(reissued.invite, reissued.token, getRequestOrigin(req));
  return NextResponse.json({ ok: true, invite: reissued.invite, delivery });
}

export async function DELETE(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const actor = await getRequestActor(req);
  if (!actor.isAdmin && deriveAccessRole(actor.member || undefined) !== 'SYS_ADMIN') {
    return forbidden();
  }
  const body = (await req.json().catch(() => null)) as { id?: string } | null;
  if (!body || typeof body.id !== 'string') {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }
  const result = await revokeInvite(body.id, issuerOf(actor));
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: statusFor(result.error) });
  }
  return NextResponse.json({ ok: true });
}
