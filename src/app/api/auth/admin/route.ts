import { NextRequest, NextResponse } from 'next/server';
import {
  ADMIN_COOKIE_NAME,
  DEFAULT_ADMIN_TTL_MS,
  DEFAULT_MEMBER_TTL_MS,
  MEMBER_COOKIE_NAME,
} from '@/lib/auth';
import {
  changeAdminPassword,
  getMemberBySession,
  isAdminSessionValid,
  issueMemberTokenForAdmin,
  revokeAdminSessions,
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
import { attemptAdminLogin } from '@/lib/loginGuard';
import { deriveAccessRole } from '@/utils/rbac';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  const unlocked = await isAdminSessionValid(token);
  return NextResponse.json({ unlocked });
}

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const limit = checkRateLimit(`admin-login:${getClientIp(req)}`, 30, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  try {
    const body = (await req.json()) as { password?: string; memberId?: string };
    const password = typeof body?.password === 'string' ? body.password : '';
    const auth = await attemptAdminLogin(password);

    if (auth.lock.locked) {
      const retryAfter = auth.lock.retryAfterSeconds || 60;
      return NextResponse.json(
        { unlocked: false, error: 'ADMIN_LOCKED', lockedUntil: auth.lock.lockedUntil, retryAfterSeconds: retryAfter },
        { status: 423, headers: { 'Retry-After': String(retryAfter) } }
      );
    }
    if (!auth.valid || !auth.token) {
      return NextResponse.json({ unlocked: false, error: 'Invalid password' }, { status: 401 });
    }

    const memberToken =
      typeof body?.memberId === 'string'
        ? await issueMemberTokenForAdmin(body.memberId)
        : null;

    const res = NextResponse.json({ unlocked: true });
    res.cookies.set(ADMIN_COOKIE_NAME, auth.token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor(DEFAULT_ADMIN_TTL_MS / 1000),
      secure: isSecureRequest(req),
    });
    if (memberToken) {
      res.cookies.set(MEMBER_COOKIE_NAME, memberToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: Math.floor(DEFAULT_MEMBER_TTL_MS / 1000),
        secure: isSecureRequest(req),
      });
    }
    return res;
  } catch {
    return NextResponse.json({ error: 'Authentication failed' }, { status: 400 });
  }
}

export async function PUT(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  try {
    const token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
    const unlocked = await isAdminSessionValid(token);
    if (!unlocked) {
      return NextResponse.json({ error: 'Admin session required' }, { status: 403 });
    }

    const body = (await req.json()) as { newPassword?: string };
    const nextPass = typeof body?.newPassword === 'string' ? body.newPassword.trim() : '';
    if (nextPass.length < 8) {
      return NextResponse.json(
        { error: 'Password must be at least 8 characters' },
        { status: 400 }
      );
    }

    await changeAdminPassword(nextPass);
    return NextResponse.json({ updated: true });
  } catch {
    return NextResponse.json({ error: 'Failed to update password' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const adminToken = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  if (adminToken && (await isAdminSessionValid(adminToken))) {
    await revokeAdminSessions();
  }
  // Locking admin drops admin rights only. The PI's member session is the one
  // exception: PI accounts sign in with the admin password, so their member
  // session ends with it. Everyone else stays signed in as themselves.
  const memberToken = req.cookies.get(MEMBER_COOKIE_NAME)?.value;
  const member = await getMemberBySession(memberToken);
  const endsMemberSession = Boolean(member && deriveAccessRole(member) === 'ADMIN_PI');
  if (member && endsMemberSession) {
    await revokeMemberSessions(member.id);
  }
  const res = NextResponse.json({ unlocked: false, memberSignedOut: endsMemberSession });
  res.cookies.set(ADMIN_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
    secure: isSecureRequest(req),
  });
  if (endsMemberSession) {
    res.cookies.set(MEMBER_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
      secure: isSecureRequest(req),
    });
  }
  return res;
}
