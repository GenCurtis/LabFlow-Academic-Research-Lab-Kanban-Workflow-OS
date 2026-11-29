import { NextRequest, NextResponse } from 'next/server';
import {
  classifyStoreError,
  getPublicWorkspaceState,
  saveWorkspaceData,
} from '@/lib/store';
import { getRequestActor } from '@/lib/session';
import { actorFromMember, authorizeWorkspaceMutation } from '@/lib/authz';
import {
  filterWorkspaceForViewer,
  mergeHiddenWorkspaceForViewer,
  restorePrivateMemberFields,
  type Viewer,
} from '@/lib/workspaceAccess';
import {
  checkRateLimit,
  forbiddenOriginResponse,
  getClientIp,
  isSameOriginRequest,
  rateLimitResponse,
} from '@/lib/requestSecurity';
import { LabWorkspaceData } from '@/types';
import { findDuplicateIds } from '@/lib/workspaceSanitize';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const actor = await getRequestActor(req);
    const state = await getPublicWorkspaceState();
    const viewer: Viewer | null = actor.member
      ? {
          id: actor.member.id,
          accessRole: actor.member.accessRole || 'STUDENT_RA',
          isAdmin: actor.isAdmin,
        }
      : actor.isAdmin
      ? { id: 'admin', accessRole: 'ADMIN_PI', isAdmin: true }
      : null;
    const visibleData = filterWorkspaceForViewer(state.data, viewer);

    return NextResponse.json({
      ...state,
      data: visibleData,
      isAdminUnlocked: actor.isAdmin,
      viewer: actor.member
        ? {
            id: actor.member.id,
            nameEn: actor.member.nameEn,
            nameZh: actor.member.nameZh,
            accessRole: actor.member.accessRole,
          }
        : null,
    });
  } catch (err) {
    console.error('Failed to load LabFlow workspace:', err);
    return NextResponse.json(
      { error: 'Failed to load workspace state' },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const actor = await getRequestActor(req);
    if (!actor.member && !actor.isAdmin) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (!isSameOriginRequest(req)) return forbiddenOriginResponse();

    const rateKey = actor.member ? `workspace:${actor.member.id}` : `workspace:admin:${getClientIp(req)}`;
    const limit = checkRateLimit(rateKey, 60, 60_000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds);

    const body = (await req.json()) as {
      data?: Partial<LabWorkspaceData>;
      expectedRevision?: number;
      requireAdmin?: boolean;
    };

    if (!body || !body.data || typeof body.data !== 'object') {
      return NextResponse.json({ error: 'Invalid workspace payload' }, { status: 400 });
    }

    if (body.requireAdmin && !actor.isAdmin) {
      return NextResponse.json({ error: 'Admin authorization required' }, { status: 403 });
    }

    const requiredCollections = [
      body.data.stages,
      body.data.tasks,
      body.data.projects,
      body.data.members,
      body.data.venues,
      body.data.resources,
      body.data.resourceMovements,
      body.data.literatureItems,
      body.data.weeklyTodos,
      body.data.directRequests,
      body.data.outreachTracks,
      body.data.checklistTemplates,
    ];
    if (
      requiredCollections.some((collection) => !Array.isArray(collection)) ||
      !body.data.notificationSettings ||
      typeof body.data.notificationSettings !== 'object' ||
      typeof body.data.allowPeerAcceptance !== 'boolean'
    ) {
      return NextResponse.json(
        { error: 'A complete workspace snapshot is required', code: 'INCOMPLETE_SNAPSHOT' },
        { status: 400 }
      );
    }
    if (
      typeof body.expectedRevision !== 'number' ||
      !Number.isFinite(body.expectedRevision) ||
      body.expectedRevision <= 0
    ) {
      return NextResponse.json(
        { error: 'A positive expectedRevision is required', code: 'REVISION_REQUIRED' },
        { status: 428 }
      );
    }

    const duplicateIds = findDuplicateIds(body.data);
    if (duplicateIds.length > 0) {
      return NextResponse.json(
        {
          error: 'Workspace snapshot contains invalid or duplicate entity ids',
          code: 'DUPLICATE_ENTITY_IDS',
          duplicates: duplicateIds.slice(0, 20),
        },
        { status: 400 }
      );
    }

    if (
      Array.isArray(body.data.resourceMovements) &&
      body.data.resourceMovements.length > 5000
    ) {
      return NextResponse.json(
        {
          error: 'Resource movement ledger is capped at 5000 entries',
          code: 'RESOURCE_LEDGER_CAP',
        },
        { status: 400 }
      );
    }

    const current = await getPublicWorkspaceState();
    const viewer: Viewer = actor.member
      ? {
          id: actor.member.id,
          accessRole: actor.member.accessRole || 'STUDENT_RA',
          isAdmin: actor.isAdmin,
        }
      : { id: 'admin', accessRole: 'ADMIN_PI', isAdmin: true };

    // Check the revision before authorization: a stale client should receive
    // 409 + the current snapshot and run its merge path, not a misleading 403.
    if (current.revision !== body.expectedRevision) {
      return NextResponse.json(
        {
          error: 'Workspace has newer changes from another session',
          data: filterWorkspaceForViewer(current.data, viewer),
          revision: current.revision,
          updatedAt: current.updatedAt,
          storageMode: current.storageMode,
          conflict: true,
        },
        { status: 409 }
      );
    }

    const incoming = body.data as LabWorkspaceData;
    const restored = restorePrivateMemberFields(current.data, incoming, viewer);
    const mergedNext = mergeHiddenWorkspaceForViewer(current.data, restored, viewer);

    if (actor.member && !actor.isAdmin) {
      const authz = authorizeWorkspaceMutation(
        current.data,
        mergedNext,
        actorFromMember(actor.member, false)
      );
      if (!authz.ok) {
        return NextResponse.json(
          { error: authz.error || 'Forbidden workspace mutation', code: 'FORBIDDEN_MUTATION' },
          { status: 403 }
        );
      }
    }

    const auditActor = actor.member
      ? actorFromMember(actor.member, actor.isAdmin)
      : { id: 'admin', name: 'Admin', accessRole: 'ADMIN_PI', isAdmin: true };
    const result = await saveWorkspaceData(mergedNext, body.expectedRevision, auditActor);
    if (result.conflict) {
      return NextResponse.json(
        {
          error: 'Workspace has newer changes from another session',
          ...result,
          data: filterWorkspaceForViewer(result.data, viewer),
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      ...result,
      data: filterWorkspaceForViewer(result.data, viewer),
    });
  } catch (err) {
    console.error('Failed to save LabFlow workspace:', err);
    const code = classifyStoreError(err);
    const status = code === 'READONLY_FILESYSTEM' || code === 'DATABASE_UNAVAILABLE' ? 503 : 500;
    const message =
      code === 'READONLY_FILESYSTEM'
        ? 'Server filesystem is read-only; configure DATABASE_URL (PostgreSQL) for persistent server saves'
        : code === 'DATABASE_UNAVAILABLE'
        ? 'PostgreSQL database is unreachable; check DATABASE_URL and ensure the database is running'
        : 'Failed to save workspace state';
    return NextResponse.json({ error: message, code }, { status });
  }
}
