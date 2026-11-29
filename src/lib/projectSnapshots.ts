import crypto from 'crypto';
import type { AccessRole, ProjectSnapshot } from '@/types';
import { appendCappedAuditLog, type AuditActor, makeAuditEvent } from '@/lib/audit';
import {
  type PersistedWorkspaceRecord,
  readRecord,
  withStoreLock,
  writeRecord,
} from '@/lib/storeCore';
import {
  buildProjectSnapshotPayload,
  hashProjectSnapshot,
  verifyProjectSnapshot,
} from '@/lib/projectSnapshot';
import { canViewProject } from '@/utils/rbac';

const MAX_SNAPSHOTS = 1000;
const MAX_PER_PROJECT = 50;

export interface ProjectSnapshotResult {
  ok: boolean;
  error?: string;
  snapshot?: ProjectSnapshot;
  revision?: number;
}

export async function createProjectSnapshot(
  projectId: string,
  actor: AuditActor
): Promise<ProjectSnapshotResult> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    const project = rec.data.projects.find((item) => item.id === projectId);
    if (!project) return { ok: false, error: 'PROJECT_NOT_FOUND' };
    const role = (actor.accessRole as AccessRole) || 'STUDENT_RA';
    const allowed =
      actor.isAdmin ||
      (canViewProject(project, actor.id, role, actor.isAdmin) &&
        (role === 'SYS_ADMIN' ||
          project.leadAuthorId === actor.id ||
          project.piId === actor.id));
    if (!allowed) return { ok: false, error: 'FORBIDDEN' };

    const tasks = rec.data.tasks.filter((task) => task.projectId === projectId);
    const payload = buildProjectSnapshotPayload(project, tasks, rec.data.members);
    const createdAt = new Date().toISOString();
    const snapshot: ProjectSnapshot = {
      id: `snapshot-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      projectId,
      projectTitle: project.title,
      createdAt,
      createdById: actor.id,
      createdByName: actor.name,
      revision: rec.revision,
      hash: hashProjectSnapshot(payload),
      payload,
    };
    const existing = rec.projectSnapshots || [];
    const projectSnapshots = existing
      .filter((item) => item.projectId === projectId)
      .slice(-(MAX_PER_PROJECT - 1));
    const otherProjects = existing.filter((item) => item.projectId !== projectId);
    const nextRevision = rec.revision + 1;
    const updated: PersistedWorkspaceRecord = {
      ...rec,
      projectSnapshots: [...otherProjects, ...projectSnapshots, snapshot].slice(-MAX_SNAPSHOTS),
      revision: nextRevision,
      updatedAt: createdAt,
      auditLog: appendCappedAuditLog(rec.auditLog, [
        makeAuditEvent(
          actor,
          'PROJECT_SNAPSHOT',
          'project',
          [projectId],
          `Project snapshot frozen (${snapshot.hash.slice(0, 12)})`,
          nextRevision
        ),
      ]),
    };
    await writeRecord(updated);
    return { ok: true, snapshot, revision: nextRevision };
  });
}

export async function getProjectSnapshots(options?: {
  projectId?: string;
  verify?: boolean;
}): Promise<Array<ProjectSnapshot & { valid?: boolean }>> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    return (rec.projectSnapshots || [])
      .filter((snapshot) => !options?.projectId || snapshot.projectId === options.projectId)
      .slice()
      .reverse()
      .map((snapshot) =>
        options?.verify ? { ...snapshot, valid: verifyProjectSnapshot(snapshot) } : snapshot
      );
  });
}
