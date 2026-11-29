import { NextRequest, NextResponse } from 'next/server';
import {
  DEFAULT_MEMBER_TTL_MS,
  MEMBER_COOKIE_NAME,
} from '@/lib/auth';
import { registerMember } from '@/lib/store';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getClientIp,
  isSameOriginRequest,
  isSecureRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';
import type { LabMember, ViewMode } from '@/types';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const limit = checkRateLimit(`member-register:${getClientIp(req)}`, 20, 60 * 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  try {
    const body = (await req.json()) as {
      nameZh?: string;
      nameEn?: string;
      role?: LabMember['role'];
      email?: string;
      pin?: string;
      preferredViews?: ViewMode[];
      defaultView?: ViewMode;
    };
    if (
      !body ||
      typeof body.nameZh !== 'string' ||
      typeof body.nameEn !== 'string' ||
      typeof body.role !== 'string' ||
      typeof body.pin !== 'string'
    ) {
      return NextResponse.json({ error: 'Invalid registration payload' }, { status: 400 });
    }

    const result = await registerMember({
      nameZh: body.nameZh,
      nameEn: body.nameEn,
      role: body.role,
      email: body.email,
      pin: body.pin,
      preferredViews: body.preferredViews,
      defaultView: body.defaultView,
    });
    if (!result.ok || !result.token || !result.member) {
      return NextResponse.json(
        { ok: false, error: result.error || 'Registration failed' },
        { status: result.error === 'EMAIL_ALREADY_EXISTS' ? 409 : 400 }
      );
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
