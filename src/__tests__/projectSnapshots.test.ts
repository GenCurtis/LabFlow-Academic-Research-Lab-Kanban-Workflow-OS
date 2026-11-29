import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDefaultWorkspaceData } from '@/lib/store';
import {
  buildProjectSnapshotPayload,
  hashProjectSnapshot,
  verifyProjectSnapshot,
} from '@/lib/projectSnapshot';
import {
  createProjectSnapshot,
  getProjectSnapshots,
} from '@/lib/projectSnapshots';
import { filterProjectSnapshotForViewer } from '@/lib/workspaceAccess';
import type { ProjectSnapshot } from '@/types';

describe('project snapshots', () => {
  let tempDir = '';
  const prevDataDir = process.env.LABFLOW_DATA_DIR;
  const prevDatabaseUrl = process.env.DATABASE_URL;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'labflow-snapshot-test-'));
    process.env.LABFLOW_DATA_DIR = tempDir;
    delete process.env.DATABASE_URL;
  });

  afterAll(async () => {
    if (prevDataDir !== undefined) process.env.LABFLOW_DATA_DIR = prevDataDir;
    else delete process.env.LABFLOW_DATA_DIR;
    if (prevDatabaseUrl !== undefined) process.env.DATABASE_URL = prevDatabaseUrl;
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('builds a deterministic hash without PINs or emails', () => {
    const workspace = getDefaultWorkspaceData();
    const project = workspace.projects[0];
    const tasks = workspace.tasks.filter((task) => task.projectId === project.id);
    const payload = buildProjectSnapshotPayload(project, tasks, workspace.members);
    const first = hashProjectSnapshot(payload);
    const second = hashProjectSnapshot(structuredClone(payload));
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).toBe(first);
    expect(JSON.stringify(payload)).not.toContain('sha256$');
    expect(JSON.stringify(payload)).not.toContain('scrypt$');
    expect(JSON.stringify(payload)).not.toContain('sessionVersion');
    expect(payload.members.every((member) => member.email === '')).toBe(true);
  });

  it('detects payload tampering through hash verification', () => {
    const workspace = getDefaultWorkspaceData();
    const project = workspace.projects[0];
    const payload = buildProjectSnapshotPayload(project, [], workspace.members);
    const snapshot: ProjectSnapshot = {
      id: 's1',
      projectId: project.id,
      projectTitle: project.title,
      createdAt: new Date().toISOString(),
      createdById: 'member-student1',
      createdByName: 'Student 1',
      revision: 1,
      hash: hashProjectSnapshot(payload),
      payload,
    };
    expect(verifyProjectSnapshot(snapshot)).toBe(true);
    const roundTripped = JSON.parse(JSON.stringify(snapshot)) as ProjectSnapshot;
    expect(verifyProjectSnapshot(roundTripped)).toBe(true);
    snapshot.payload.project.title = 'Tampered';
    expect(verifyProjectSnapshot(snapshot)).toBe(false);
  });

  it('freezes a project server-side and exposes a verifiable snapshot', async () => {
    const workspace = getDefaultWorkspaceData();
    const project = workspace.projects[0];
    const leadId = project.leadAuthorId;
    const lead = workspace.members.find((member) => member.id === leadId)!;
    const result = await createProjectSnapshot(project.id, {
      id: lead.id,
      name: lead.nameEn || lead.nameZh,
      accessRole: 'PROJECT_LEAD',
      isAdmin: false,
    });
    expect(result.ok).toBe(true);
    expect(result.snapshot?.hash).toMatch(/^[a-f0-9]{64}$/);
    const snapshots = await getProjectSnapshots({ projectId: project.id, verify: true });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].valid).toBe(true);
  });

  it('filters PI_ONLY tasks out of a snapshot for an ordinary viewer', () => {
    const workspace = getDefaultWorkspaceData();
    const project = workspace.projects[0];
    const visibleTask = workspace.tasks.find(
      (task) =>
        task.projectId === project.id && (task.visibility || 'PUBLIC') === 'PUBLIC'
    )!;
    const hiddenTask = {
      ...visibleTask,
      id: 'task-hidden-pi-only',
      title: 'PI only canary',
      visibility: 'PI_ONLY' as const,
      leadAuthor: workspace.members.find((member) => member.id === 'member-postdoc')!,
      pi: workspace.members.find((member) => member.id === 'member-postdoc')!,
    };
    const payload = buildProjectSnapshotPayload(
      project,
      [visibleTask, hiddenTask],
      workspace.members
    );
    const snapshot: ProjectSnapshot = {
      id: 's-filter',
      projectId: project.id,
      projectTitle: project.title,
      createdAt: new Date().toISOString(),
      createdById: project.leadAuthorId,
      createdByName: 'Lead',
      revision: 1,
      hash: hashProjectSnapshot(payload),
      payload,
    };
    const filtered = filterProjectSnapshotForViewer(snapshot, {
      id: 'member-student2',
      accessRole: 'STUDENT_RA',
      isAdmin: false,
    });
    expect(filtered.payload.tasks.map((task) => task.id)).toContain(visibleTask.id);
    expect(filtered.payload.tasks.map((task) => task.id)).not.toContain(
      'task-hidden-pi-only'
    );
    expect(filtered.viewerFiltered).toBe(true);
    expect(filtered.filteredHash).toBe(hashProjectSnapshot(filtered.payload));
    expect(filtered.payload.members.map((member) => member.id)).not.toContain(
      'member-postdoc'
    );
    expect(verifyProjectSnapshot(snapshot)).toBe(true);
  });

  it('rejects snapshots from unrelated members and unknown projects', async () => {
    const workspace = getDefaultWorkspaceData();
    const project = workspace.projects[0];
    const outsider = workspace.members.find(
      (member) =>
        member.id !== project.leadAuthorId &&
        member.id !== project.piId &&
        !project.memberIds?.includes(member.id)
    )!;
    const denied = await createProjectSnapshot(project.id, {
      id: outsider.id,
      name: outsider.nameEn || outsider.nameZh,
      accessRole: 'STUDENT_RA',
      isAdmin: false,
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toBe('FORBIDDEN');
    const missing = await createProjectSnapshot('proj-missing', {
      id: outsider.id,
      name: outsider.nameEn || outsider.nameZh,
      accessRole: 'STUDENT_RA',
      isAdmin: false,
    });
    expect(missing.error).toBe('PROJECT_NOT_FOUND');
  });
});
