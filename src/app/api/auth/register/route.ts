import { NextRequest, NextResponse } from 'next/server';
import { DEFAULT_MEMBER_TTL_MS, MEMBER_COOKIE_NAME } from '@/lib/auth';
import { registerWithInvite } from '@/lib/memberInvites';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getClientIp,
  isSameOriginRequest,
  isSecureRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';
import type { ViewMode } from '@/types';

export const dynamic = 'force-dynamic';

const INVITE_ERROR_STATUS: Record<string, number> = {
  INVITE_INVALID: 404,
  INVITE_EXPIRED: 410,
  INVITE_USED: 410,
  INVITE_REVOKED: 410,
  EMAIL_ALREADY_EXISTS: 409,
};

/**
 * Registration requires a pending invite issued by a lab manager. Role and
 * email are taken from the invite; the body only supplies names, PIN and views.
 */
export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const limit = checkRateLimit(`member-register:${getClientIp(req)}`, 20, 60 * 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  try {
    const body = (await req.json()) as {
      inviteToken?: string;
      nameZh?: string;
      nameEn?: string;
      pin?: string;
      preferredViews?: ViewMode[];
      defaultView?: ViewMode;
    };
    if (!body || typeof body.inviteToken !== 'string' || !body.inviteToken) {
      return NextResponse.json(
        { ok: false, error: 'INVITE_REQUIRED' },
        { status: 403 }
      );
    }
    if (
      typeof body.nameZh !== 'string' ||
      typeof body.nameEn !== 'string' ||
      typeof body.pin !== 'string'
    ) {
      return NextResponse.json({ error: 'Invalid registration payload' }, { status: 400 });
    }

    const result = await registerWithInvite(body.inviteToken, {
      nameZh: body.nameZh,
      nameEn: body.nameEn,
      pin: body.pin,
      preferredViews: body.preferredViews,
      defaultView: body.defaultView,
    });
    if (!result.ok || !result.token || !result.member) {
      const error = result.error || 'REGISTRATION_FAILED';
      return NextResponse.json({ ok: false, error }, { status: INVITE_ERROR_STATUS[error] || 400 });
    }

    const res = NextResponse.json({ ok: true, member: result.member, revision: result.revision });
    res.cookies.set(MEMBER_COOKIE_NAME, result.token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor(DEFAULT_MEMBER_TTL_MS / 1000),
      secure: isSecureRequest(req),
    });
    return res;
  } catch {
    return NextResponse.json({ error: 'Registration failed' }, { status: 500 });
  }
}
