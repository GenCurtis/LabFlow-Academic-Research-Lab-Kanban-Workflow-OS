import { NextRequest, NextResponse } from 'next/server';
import { getAuditEvents } from '@/lib/store';
import { getRequestActor } from '@/lib/session';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const actor = await getRequestActor(req);
  const canRead = actor.isAdmin;
  if (!canRead) {
    return NextResponse.json({ error: 'Admin session required' }, { status: 403 });
  }

  const rawLimit = Number(req.nextUrl.searchParams.get('limit') || 100);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
  const events = await getAuditEvents(limit);
  return NextResponse.json({ events });
}
