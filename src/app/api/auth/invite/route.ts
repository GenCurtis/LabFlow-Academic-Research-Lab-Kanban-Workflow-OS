import { NextRequest, NextResponse } from 'next/server';
import { previewInvite } from '@/lib/memberInvites';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/requestSecurity';

export const dynamic = 'force-dynamic';

/**
 * Public: returns the prefill for a pending invite. The token travels in a
 * header so it does not land in access logs a second time.
 */
export async function GET(req: NextRequest) {
  const limit = checkRateLimit(`invite-preview:${getClientIp(req)}`, 30, 10 * 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);
  const token = req.headers.get('x-invite-token') || '';
  const result = await previewInvite(token);
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error },
      { status: result.error === 'INVITE_INVALID' ? 404 : 410, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  return NextResponse.json({ ok: true, invite: result.invite }, { headers: { 'Cache-Control': 'no-store' } });
}
