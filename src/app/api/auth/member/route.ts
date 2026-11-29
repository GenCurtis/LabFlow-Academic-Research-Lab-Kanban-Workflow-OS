import { NextRequest, NextResponse } from 'next/server';
import {
  DEFAULT_MEMBER_TTL_MS,
  MEMBER_COOKIE_NAME,
} from '@/lib/auth';
import {
  authenticateMemberPin,
  changeMemberPin,
  getMemberBySession,
  revokeMemberSessions,
} from '@/lib/store';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getClientIp,
  isSameOriginRequest,
  isSecureRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';

export const dynamic = 'force-dynamic';

function memberCookieOptions(req: NextRequest) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: Math.floor(DEFAULT_MEMBER_TTL_MS / 1000),
    secure: isSecureRequest(req),
  };
}

export async function GET(req: NextRequest) {
  const token = req.cookies.get(MEMBER_COOKIE_NAME)?.value;
  const member = await getMemberBySession(token);
  return NextResponse.json({ authenticated: Boolean(member), member });
}

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();

  try {
    const body = (await req.json()) as {
      memberId?: string;
      pin?: string;
    };
    if (!body?.memberId || typeof body.pin !== 'string') {
      return NextResponse.json({ error: 'memberId and pin are required' }, { status: 400 });
    }

    const limit = checkRateLimit(
      `member-login:${body.memberId}:${getClientIp(req)}`,
      10,
      60_000
    );
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

    const result = await authenticateMemberPin(body.memberId, body.pin);
    if (!result.ok || !result.token || !result.member) {
      const status =
        result.error === 'MEMBER_NOT_FOUND'
          ? 404
          : result.error === 'ADMIN_PIN_RESET_REQUIRED' ||
            result.error === 'ADMIN_PASSWORD_REQUIRED'
          ? 403
          : 401;
      return NextResponse.json(
        { ok: false, error: result.error || 'Invalid PIN' },
        { status }
      );
    }

    const res = NextResponse.json({ ok: true, member: result.member, revision: result.revision });
    res.cookies.set(MEMBER_COOKIE_NAME, result.token, memberCookieOptions(req));
    return res;
  } catch {
    return NextResponse.json({ error: 'Authentication failed' }, { status: 400 });
  }
}

export async function PUT(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const token = req.cookies.get(MEMBER_COOKIE_NAME)?.value;
  const member = await getMemberBySession(token);
  if (!member) {
    return NextResponse.json({ error: 'Member session required' }, { status: 401 });
  }

  const limit = checkRateLimit(`member-pin:${member.id}`, 10, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  try {
    const body = (await req.json()) as {
      currentPin?: string;
      nextPin?: string;
    };
    if (typeof body?.currentPin !== 'string' || typeof body?.nextPin !== 'string') {
      return NextResponse.json(
        { error: 'currentPin and nextPin are required' },
        { status: 400 }
      );
    }
    const result = await changeMemberPin(member.id, body.currentPin, body.nextPin);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error || 'PIN change failed' },
        { status: result.error === 'INVALID_PIN' ? 401 : 400 }
      );
    }
    const res = NextResponse.json({ ok: true, revision: result.revision });
    if (result.token) {
      res.cookies.set(MEMBER_COOKIE_NAME, result.token, memberCookieOptions(req));
    }
    return res;
  } catch {
    return NextResponse.json({ error: 'PIN change failed' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const token = req.cookies.get(MEMBER_COOKIE_NAME)?.value;
  const member = await getMemberBySession(token);
  if (member) {
    await revokeMemberSessions(member.id);
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(MEMBER_COOKIE_NAME, '', {
    ...memberCookieOptions(req),
    maxAge: 0,
  });
  return res;
}
