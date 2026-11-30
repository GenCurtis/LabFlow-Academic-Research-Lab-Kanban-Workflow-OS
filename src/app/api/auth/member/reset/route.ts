import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME } from '@/lib/auth';
import { isAdminSessionValid, resetMemberPinAsAdmin } from '@/lib/store';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getClientIp,
  isSameOriginRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';
import { clearLoginGuard } from '@/lib/loginGuard';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const limit = checkRateLimit(`member-reset:${getClientIp(req)}`, 20, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  const token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  const isAdminUnlocked = await isAdminSessionValid(token);
  if (!isAdminUnlocked) {
    return NextResponse.json({ error: 'Admin session required' }, { status: 403 });
  }

  try {
    const body = (await req.json()) as { memberId?: string; newPin?: string };
    if (typeof body?.memberId !== 'string' || typeof body?.newPin !== 'string') {
      return NextResponse.json(
        { error: 'memberId and newPin are required' },
        { status: 400 }
      );
    }
    const result = await resetMemberPinAsAdmin(body.memberId, body.newPin);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error || 'PIN reset failed' },
        { status: result.error === 'MEMBER_NOT_FOUND' ? 404 : 400 }
      );
    }
    // A fresh PIN from the admin also lifts any lockout on the account.
    await clearLoginGuard(body.memberId);
    return NextResponse.json({ ok: true, revision: result.revision });
  } catch {
    return NextResponse.json({ error: 'PIN reset failed' }, { status: 500 });
  }
}
