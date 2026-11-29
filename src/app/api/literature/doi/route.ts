import { NextRequest, NextResponse } from 'next/server';
import { getRequestActor } from '@/lib/session';
import { isValidDoi, mapCrossrefWork } from '@/utils/doi';
import { normalizeDoi } from '@/utils/literature';
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from '@/lib/requestSecurity';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const actor = await getRequestActor(req);
  if (!actor.member && !actor.isAdmin) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const limit = checkRateLimit(`doi:${actor.member?.id || getClientIp(req)}`, 20, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  const doi = normalizeDoi(req.nextUrl.searchParams.get('doi'));
  if (!doi || !isValidDoi(doi)) {
    return NextResponse.json({ error: 'A valid DOI is required' }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: 'DOI lookup failed', status: res.status },
        { status: res.status === 404 ? 404 : 502 }
      );
    }
    const metadata = mapCrossrefWork(await res.json());
    if (!metadata) {
      return NextResponse.json({ error: 'DOI metadata unavailable' }, { status: 502 });
    }
    return NextResponse.json({ metadata });
  } catch {
    return NextResponse.json({ error: 'DOI lookup timed out or failed' }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
