import { NextRequest, NextResponse } from 'next/server';
import { getRequestActor } from '@/lib/session';
import { actorFromMember } from '@/lib/authz';
import { getPublicWorkspaceState } from '@/lib/storeCore';
import { canViewProject } from '@/utils/rbac';
import { filterProjectSnapshotForViewer, type Viewer } from '@/lib/workspaceAccess';
import {
  createProjectSnapshot,
  getProjectSnapshots,
} from '@/lib/projectSnapshots';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getClientIp,
  isSameOriginRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: { projectId: string };
}

export async function GET(req: NextRequest, context: RouteContext) {
  const actor = await getRequestActor(req);
  if (!actor.member && !actor.isAdmin) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const readLimit = checkRateLimit(
    `snapshot-read:${actor.member?.id || getClientIp(req)}`,
    30,
    60_000
  );
  if (!readLimit.allowed) return rateLimitResponse(readLimit.retryAfterSeconds);
  const { projectId } = context.params;
  const state = await getPublicWorkspaceState();
  const project = state.data.projects.find((item) => item.id === projectId);
  if (!project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }
  const canView =
    actor.isAdmin ||
    (actor.member &&
      canViewProject(
        project,
        actor.member.id,
        actor.member.accessRole || 'STUDENT_RA',
        false
      ));
  if (!canView) {
    return NextResponse.json({ error: 'Project access required' }, { status: 403 });
  }
  const snapshots = await getProjectSnapshots({
    projectId,
    verify: req.nextUrl.searchParams.get('verify') === '1',
  });
  const viewer: Viewer = actor.isAdmin
    ? { id: 'admin', accessRole: 'ADMIN_PI', isAdmin: true }
    : {
        id: actor.member!.id,
        accessRole: actor.member!.accessRole || 'STUDENT_RA',
        isAdmin: false,
      };
  return NextResponse.json({
    snapshots: snapshots.map((snapshot) =>
      filterProjectSnapshotForViewer(snapshot, viewer)
    ),
  });
}

export async function POST(req: NextRequest, context: RouteContext) {
  if (!isSameOriginRequest(req)) return forbiddenOriginResponse();
  const actor = await getRequestActor(req);
  if (!actor.member && !actor.isAdmin) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  const limit = checkRateLimit(
    `project-snapshot:${actor.member?.id || getClientIp(req)}`,
    10,
    60_000
  );
  if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

  const auditActor = actor.member
    ? actorFromMember(actor.member, actor.isAdmin)
    : { id: 'admin', name: 'Admin', accessRole: 'ADMIN_PI', isAdmin: true };
  const result = await createProjectSnapshot(context.params.projectId, auditActor);
  if (!result.ok) {
    const status =
      result.error === 'PROJECT_NOT_FOUND' ? 404 : result.error === 'FORBIDDEN' ? 403 : 400;
    return NextResponse.json({ error: result.error || 'Snapshot failed' }, { status });
  }
  const snapshot = result.snapshot!;
  return NextResponse.json({
    ok: true,
    // The frozen payload stays server-side; the client only needs metadata.
    snapshot: {
      id: snapshot.id,
      projectId: snapshot.projectId,
      projectTitle: snapshot.projectTitle,
      createdAt: snapshot.createdAt,
      createdById: snapshot.createdById,
      createdByName: snapshot.createdByName,
      revision: snapshot.revision,
      hash: snapshot.hash,
    },
    revision: result.revision,
  });
}
