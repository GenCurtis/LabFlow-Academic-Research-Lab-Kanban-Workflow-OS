import { NextRequest, NextResponse } from 'next/server';
import { getPublicWorkspaceState } from '@/lib/store';
import { getRequestActor } from '@/lib/session';
import {
  dispatchWorkspaceEvent,
  WorkspaceEventInput,
} from '@/lib/notificationDispatcher';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getRequestOrigin,
  isSameOriginRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';
import { NotificationEventKind } from '@/types';

export const dynamic = 'force-dynamic';

const ALLOWED_EVENTS = new Set<NotificationEventKind>([
  'blocker',
  'pi_review',
  'public_request',
  'test',
]);

export async function POST(req: NextRequest) {
  try {
    const actor = await getRequestActor(req);
    if (!actor.member && !actor.isAdmin) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (!isSameOriginRequest(req)) return forbiddenOriginResponse();

    const limit = checkRateLimit(
      `notification-event:${actor.member?.id || 'admin'}`,
      30,
      60_000
    );
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

    const body = (await req.json()) as Partial<WorkspaceEventInput>;
    if (!body || !body.type || !ALLOWED_EVENTS.has(body.type) || !body.title?.trim()) {
      return NextResponse.json({ error: 'Invalid notification event payload' }, { status: 400 });
    }
    if (
      body.title.length > 200 ||
      (body.subtitle?.length || 0) > 300 ||
      (body.body?.length || 0) > 2000 ||
      (body.projectTag?.length || 0) > 120 ||
      (body.deadline?.length || 0) > 80
    ) {
      return NextResponse.json({ error: 'Notification event payload too large' }, { status: 400 });
    }
    if (body.type === 'test' && !actor.isAdmin) {
      return NextResponse.json({ error: 'Admin unlock required for test notifications' }, { status: 403 });
    }
    if (body.appUrl) {
      try {
        const requested = new URL(body.appUrl);
        const allowed = process.env.LABFLOW_APP_URL;
        // Host comparison: behind a TLS proxy the server may see http while
        // the browser (and the link) use https.
        const allowedHost = new URL(allowed || getRequestOrigin(req)).host;
        if (requested.host !== allowedHost) {
          return NextResponse.json({ error: 'Notification appUrl is not allowed' }, { status: 400 });
        }
      } catch {
        return NextResponse.json({ error: 'Invalid notification appUrl' }, { status: 400 });
      }
    }

    const { data: workspace } = await getPublicWorkspaceState();
    const requestOrigin = getRequestOrigin(req);
    const actorName = actor.isAdmin
      ? 'Admin'
      : actor.member?.nameEn || actor.member?.nameZh || 'Member';

    const outcome = await dispatchWorkspaceEvent({
      workspace,
      event: {
        type: body.type,
        title: body.title.trim(),
        subtitle: body.subtitle?.trim(),
        body: body.body?.trim(),
        actorName,
        targetName: body.targetName?.trim(),
        projectTag: body.projectTag?.trim(),
        deadline: body.deadline?.trim(),
        isPrivate: Boolean(body.isPrivate),
        appUrl: body.appUrl?.trim() || requestOrigin,
      },
    });

    return NextResponse.json({ ok: true, outcome });
  } catch (err) {
    console.error('Notification event dispatch error:', err);
    return NextResponse.json(
      { error: 'Failed to dispatch notification event' },
      { status: 500 }
    );
  }
}
