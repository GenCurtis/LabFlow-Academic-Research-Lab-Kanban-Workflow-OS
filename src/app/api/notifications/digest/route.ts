import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME } from '@/lib/auth';
import { getResolvedIntegrationSecrets } from '@/lib/integrationStore';
import { dispatchWorkspaceDigest } from '@/lib/notificationDispatcher';
import { getPublicWorkspaceState, isAdminSessionValid } from '@/lib/store';
import { getRequestActor } from '@/lib/session';
import { filterWorkspaceForViewer, type Viewer } from '@/lib/workspaceAccess';
import { buildWorkspaceDigestReport } from '@/utils/notificationPayloads';
import { getRequestOrigin, isSameOriginRequest } from '@/lib/requestSecurity';

export const dynamic = 'force-dynamic';

function timingSafeMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * GET is for cron only (secret header). A browser can be made to issue a
 * cross-site GET with the admin's cookies, so GET never acts on an admin
 * session; the Settings button uses POST.
 */
async function authorizeDigestTrigger(
  req: NextRequest,
  options: { allowAdminSession: boolean }
): Promise<{
  authorized: boolean;
  reason?: string;
}> {
  const [tokenCookie, secrets] = [
    req.cookies.get(ADMIN_COOKIE_NAME)?.value,
    await getResolvedIntegrationSecrets(),
  ];

  const isAdmin = options.allowAdminSession && (await isAdminSessionValid(tokenCookie));
  if (isAdmin) {
    if (!isSameOriginRequest(req)) {
      return { authorized: false, reason: 'Cross-origin digest trigger rejected' };
    }
    return { authorized: true };
  }

  const authHeader = req.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  // Header only: a secret in the query string ends up in access logs and
  // browser history.
  const headerSecret = req.headers.get('x-cron-secret')?.trim() || '';
  const candidate = bearer || headerSecret;

  if (secrets.cronSecret && timingSafeMatch(candidate, secrets.cronSecret)) {
    return { authorized: true };
  }

  return {
    authorized: false,
    reason: secrets.cronSecret
      ? 'Valid CRON_SECRET bearer token or unlocked Admin session required'
      : 'Unlocked Admin session required (or configure CRON_SECRET for automated cron triggers)',
  };
}

/**
 * Scheduled cron endpoint for Scheme D Weekly & 48h Deadline Digest.
 * Supports Vercel Cron / GitHub Actions / crontab via Authorization: Bearer <CRON_SECRET>.
 */
export async function GET(req: NextRequest) {
  try {
    const previewOnly = req.nextUrl.searchParams.get('preview') === '1';
    const actor = await getRequestActor(req);
    const viewer: Viewer | null = actor.member
      ? {
          id: actor.member.id,
          accessRole: actor.member.accessRole || 'STUDENT_RA',
          isAdmin: actor.isAdmin,
        }
      : actor.isAdmin
      ? { id: 'admin', accessRole: 'ADMIN_PI', isAdmin: true }
      : null;
    const [{ data: workspace }, secrets] = await Promise.all([
      getPublicWorkspaceState(),
      getResolvedIntegrationSecrets(),
    ]);

    if (previewOnly) {
      if (!viewer) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
      }
      const report = buildWorkspaceDigestReport(
        filterWorkspaceForViewer(workspace, viewer),
        {
          appUrl: secrets.appBaseUrl || getRequestOrigin(req),
          extraRecipients: actor.isAdmin ? secrets.digestEmailTo : [],
        }
      );
      return NextResponse.json({ previewOnly: true, report });
    }

    const auth = await authorizeDigestTrigger(req, { allowAdminSession: false });
    if (!auth.authorized) {
      return NextResponse.json({ error: auth.reason }, { status: 401 });
    }

    const { report, outcome } = await dispatchWorkspaceDigest({
      workspace,
      appUrlOverride: secrets.appBaseUrl || getRequestOrigin(req),
      secretsOverride: secrets,
    });

    return NextResponse.json({ ok: true, report, outcome });
  } catch (err) {
    console.error('Digest GET route error:', err);
    return NextResponse.json({ error: 'Failed to run scheduled digest' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { previewOnly?: boolean };
    const actor = await getRequestActor(req);
    const viewer: Viewer | null = actor.member
      ? {
          id: actor.member.id,
          accessRole: actor.member.accessRole || 'STUDENT_RA',
          isAdmin: actor.isAdmin,
        }
      : actor.isAdmin
      ? { id: 'admin', accessRole: 'ADMIN_PI', isAdmin: true }
      : null;
    const [{ data: workspace }, secrets] = await Promise.all([
      getPublicWorkspaceState(),
      getResolvedIntegrationSecrets(),
    ]);

    if (body?.previewOnly) {
      if (!viewer) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
      }
      const report = buildWorkspaceDigestReport(
        filterWorkspaceForViewer(workspace, viewer),
        {
          appUrl: secrets.appBaseUrl || getRequestOrigin(req),
          extraRecipients: actor.isAdmin ? secrets.digestEmailTo : [],
        }
      );
      return NextResponse.json({ previewOnly: true, report });
    }

    const auth = await authorizeDigestTrigger(req, { allowAdminSession: true });
    if (!auth.authorized) {
      return NextResponse.json({ error: auth.reason }, { status: 403 });
    }

    const { report, outcome } = await dispatchWorkspaceDigest({
      workspace,
      appUrlOverride: secrets.appBaseUrl || getRequestOrigin(req),
      secretsOverride: secrets,
    });

    return NextResponse.json({ ok: true, report, outcome });
  } catch (err) {
    console.error('Digest POST route error:', err);
    return NextResponse.json({ error: 'Failed to dispatch digest' }, { status: 500 });
  }
}
