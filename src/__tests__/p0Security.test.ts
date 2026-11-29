import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET, PUT } from '@/app/api/labflow/route';
import { POST as resetMemberPinRoute } from '@/app/api/auth/member/reset/route';
import {
  authenticateAdminPassword,
  authenticateMemberPin,
  changeAdminPassword,
  changeMemberPin,
  getAuditEvents,
  getDefaultWorkspaceData,
  getMemberBySession,
  getPublicWorkspaceState,
  isAdminSessionValid,
  resetMemberPinAsAdmin,
} from '@/lib/store';
import { authorizeWorkspaceMutation } from '@/lib/authz';
import { filterWorkspaceForViewer, mergeHiddenWorkspaceForViewer } from '@/lib/workspaceAccess';
import { mergeWorkspaceData } from '@/utils/workspaceMerge';
import type { LabWorkspaceData } from '@/types';

describe('P0 server auth, PIN privacy, audit and merge', () => {
  let tempDir = '';
  const prevDataDir = process.env.LABFLOW_DATA_DIR;
  const prevDatabaseUrl = process.env.DATABASE_URL;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'labflow-p0-test-'));
    process.env.LABFLOW_DATA_DIR = tempDir;
    delete process.env.DATABASE_URL;
  });

  afterAll(async () => {
    if (prevDataDir !== undefined) process.env.LABFLOW_DATA_DIR = prevDataDir;
    else delete process.env.LABFLOW_DATA_DIR;
    if (prevDatabaseUrl !== undefined) process.env.DATABASE_URL = prevDatabaseUrl;
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('strips PIN hashes from public GET and returns hasPin', async () => {
    const unclaimed = await authenticateMemberPin('member-student2', '2468');
    expect(unclaimed.ok).toBe(false);
    expect(unclaimed.error).toBe('ADMIN_PIN_RESET_REQUIRED');
    const reset = await resetMemberPinAsAdmin('member-student2', '2468');
    expect(reset.ok).toBe(true);
    const auth = await authenticateMemberPin('member-student2', '2468');
    expect(auth.ok).toBe(true);

    const publicRes = await GET(
      new NextRequest('http://localhost:3000/api/labflow')
    );
    expect(publicRes.status).toBe(200);
    const publicBody = (await publicRes.json()) as {
      data: LabWorkspaceData;
    };
    const student = publicBody.data.members.find((m) => m.id === 'member-student2');
    expect(student?.pin).toBeUndefined();
    expect(student?.hasPin).toBe(true);
    expect(JSON.stringify(publicBody)).not.toContain('sessionVersion');

    const admin = await authenticateAdminPassword('admin888');
    const adminRes = await GET(
      new NextRequest('http://localhost:3000/api/labflow', {
        headers: { Cookie: `labflow_admin_session=${admin.token}` },
      })
    );
    const adminBody = (await adminRes.json()) as { data: LabWorkspaceData };
    const adminStudent = adminBody.data.members.find((m) => m.id === 'member-student2');
    expect(adminStudent?.pin).toBeUndefined();
    expect(adminStudent?.hasPin).toBe(true);
    expect(JSON.stringify(adminBody)).not.toContain('sessionVersion');
  });

  it('does not expose task/project/request data or member emails to anonymous GET', async () => {
    const res = await GET(new NextRequest('http://localhost:3000/api/labflow'));
    const body = (await res.json()) as { data: LabWorkspaceData };
    expect(body.data.tasks).toEqual([]);
    expect(body.data.projects).toEqual([]);
    expect(body.data.directRequests).toEqual([]);
    expect(body.data.members.every((member) => member.email === '')).toBe(true);
  });

  it('projects weekly todos and member emails for a student session', async () => {
    const auth = await authenticateMemberPin('member-student2', '2468');
    expect(auth.ok).toBe(true);
    const res = await GET(
      new NextRequest('http://localhost:3000/api/labflow', {
        headers: { Cookie: `labflow_member_session=${auth.token}` },
      })
    );
    const body = (await res.json()) as { data: LabWorkspaceData };
    expect(
      (body.data.weeklyTodos || []).every((todo) => todo.memberId === 'member-student2')
    ).toBe(true);
    expect(
      body.data.members
        .filter((member) => member.id !== 'member-student2')
        .every((member) => member.email === '')
    ).toBe(true);
    expect(
      body.data.members.find((member) => member.id === 'member-student2')?.email
    ).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain('sessionVersion');
  });

  it('rejects anonymous first-claim of the PI account', async () => {
    const result = await authenticateMemberPin('member-pi', '1234');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('ADMIN_PASSWORD_REQUIRED');
    expect(result.token).toBeUndefined();
  });

  it('does not leak nested PIN hashes through task assignees', async () => {
    const auth = await authenticateMemberPin('member-student2', '2468');
    const res = await GET(
      new NextRequest('http://localhost:3000/api/labflow', {
        headers: { Cookie: `labflow_member_session=${auth.token}` },
      })
    );
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain('sha256$');
    expect(text).not.toContain('"pin"');
  });

  it('requires auth for PUT and blocks self-elevation while allowing own preferences', async () => {
    const unauth = await PUT(
      new NextRequest('http://localhost:3000/api/labflow', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: getDefaultWorkspaceData() }),
      })
    );
    expect(unauth.status).toBe(401);

    const memberAuth = await authenticateMemberPin('member-student2', '2468');
    expect(memberAuth.token).toBeTruthy();
    const publicState = await getPublicWorkspaceState();
    const snapshot = structuredClone(publicState.data) as LabWorkspaceData;
    const me = snapshot.members.find((m) => m.id === 'member-student2');
    expect(me).toBeDefined();
    me!.preferredViews = ['kanban', 'todos'];

    const okRes = await PUT(
      new NextRequest('http://localhost:3000/api/labflow', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `labflow_member_session=${memberAuth.token}`,
        },
        body: JSON.stringify({
          data: snapshot,
          expectedRevision: publicState.revision,
        }),
      })
    );
    expect(okRes.status).toBe(200);

    const afterOk = await getPublicWorkspaceState();
    const escalated = structuredClone(afterOk.data) as LabWorkspaceData;
    const other = escalated.members.find((m) => m.id === 'member-student2');
    expect(other).toBeDefined();
    other!.accessRole = 'ADMIN_PI';

    const deniedRes = await PUT(
      new NextRequest('http://localhost:3000/api/labflow', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `labflow_member_session=${memberAuth.token}`,
        },
        body: JSON.stringify({
          data: escalated,
          expectedRevision: afterOk.revision,
        }),
      })
    );
    expect(deniedRes.status).toBe(403);
  });

  it('rejects a workspace PUT without a positive revision precondition', async () => {
    const auth = await authenticateMemberPin('member-student2', '2468');
    const state = await getPublicWorkspaceState();
    const res = await PUT(
      new NextRequest('http://localhost:3000/api/labflow', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `labflow_member_session=${auth.token}`,
        },
        body: JSON.stringify({ data: state.data }),
      })
    );
    expect(res.status).toBe(428);
  });

  it('enforces server-side task/stage authorization deterministically', () => {
    const workspace = getDefaultWorkspaceData();
    const student = workspace.members.find((m) => m.id === 'member-student2')!;

    const changedStages = structuredClone(workspace);
    changedStages.stages[0].labelEn = 'Hacked';
    expect(
      authorizeWorkspaceMutation(workspace, changedStages, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const task = workspace.tasks.find(
      (t) => t.leadAuthor?.id === 'member-student2'
    )!;
    const changedTask = structuredClone(workspace);
    const target = changedTask.tasks.find((t) => t.id === task.id)!;
    target.title = 'My own edit';
    expect(
      authorizeWorkspaceMutation(workspace, changedTask, {
        id: 'member-student2',
        name: 'Student 2',
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(true);

    expect(
      authorizeWorkspaceMutation(workspace, changedTask, {
        id: 'member-student3',
        name: 'Student 3',
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const takeover = structuredClone(workspace);
    const stolenTask = takeover.tasks.find((t) => t.id === task.id)!;
    stolenTask.leadAuthor = { ...stolenTask.leadAuthor, id: 'member-student3' };
    stolenTask.title = 'Taken over';
    expect(
      authorizeWorkspaceMutation(workspace, takeover, {
        id: 'member-student3',
        name: 'Student 3',
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const claimed = structuredClone(workspace);
    const resource = claimed.resources[0];
    resource.currentUser = student.nameEn;
    resource.status = 'OCCUPIED';
    expect(
      authorizeWorkspaceMutation(workspace, claimed, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(true);

    const renamed = structuredClone(workspace);
    renamed.resources[0].nameEn = 'Hijacked';
    expect(
      authorizeWorkspaceMutation(workspace, renamed, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);
  });

  it('blocks role, creation, project, weekly and direct-request bypasses', () => {
    const workspace = getDefaultWorkspaceData();
    const sysAdmin = {
      id: 'member-sys',
      name: 'Sys Admin',
      accessRole: 'SYS_ADMIN',
      isAdmin: false,
    };

    const escalated = structuredClone(workspace);
    const targetMember = escalated.members.find((m) => m.id === 'member-student2')!;
    targetMember.role = 'PI';
    delete targetMember.accessRole;
    expect(authorizeWorkspaceMutation(workspace, escalated, sysAdmin).ok).toBe(false);

    const student = workspace.members.find((m) => m.id === 'member-student2')!;
    const task = workspace.tasks[0];
    const newTask = structuredClone(workspace);
    newTask.tasks.push({
      ...task,
      id: 'task-created-by-student',
      title: 'Injected accepted task',
      stage: 'ACCEPTED',
      leadAuthor: student,
      pi: workspace.members[0],
    });
    expect(
      authorizeWorkspaceMutation(workspace, newTask, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const generalTask = structuredClone(workspace);
    generalTask.tasks.push({
      ...task,
      id: 'task-general-by-student',
      title: 'General task',
      projectId: 'proj-general',
      stage: 'IDEATION',
      leadAuthor: student,
      pi: workspace.members[0],
    });
    expect(
      authorizeWorkspaceMutation(workspace, generalTask, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(true);

    const generalBadPi = structuredClone(generalTask);
    generalBadPi.tasks[generalBadPi.tasks.length - 1].pi = workspace.members.find(
      (member) => member.id === 'member-student3'
    )!;
    expect(
      authorizeWorkspaceMutation(workspace, generalBadPi, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const unknownProjectTask = structuredClone(generalTask);
    unknownProjectTask.tasks[unknownProjectTask.tasks.length - 1].projectId = 'proj-unknown';
    expect(
      authorizeWorkspaceMutation(workspace, unknownProjectTask, {
        id: student.id,
        name: student.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const projectLead = workspace.projects.find(
      (project) => project.leadAuthorId === 'member-student1'
    );
    if (projectLead) {
      const leadWorkspace = structuredClone(workspace);
      const leadProject = leadWorkspace.projects.find((p) => p.id === projectLead.id)!;
      leadProject.status = 'REVISION';
      expect(
        authorizeWorkspaceMutation(workspace, leadWorkspace, {
          id: 'member-student1',
          name: 'Student 1',
          accessRole: 'PROJECT_LEAD',
          isAdmin: false,
        }).ok
      ).toBe(true);
      const acceptedProject = structuredClone(workspace);
      acceptedProject.projects.find((p) => p.id === projectLead.id)!.status = 'ACCEPTED';
      expect(
        authorizeWorkspaceMutation(workspace, acceptedProject, {
          id: 'member-student1',
          name: 'Student 1',
          accessRole: 'PROJECT_LEAD',
          isAdmin: false,
        }).ok
      ).toBe(true);
    }

    const memberProject = workspace.projects.find(
      (project) =>
        project.memberIds?.includes('member-student3') &&
        project.leadAuthorId !== 'member-student3' &&
        project.piId !== 'member-student3'
    );
    if (memberProject) {
      const assetsTamper = structuredClone(workspace);
      const tamperedProject = assetsTamper.projects.find((p) => p.id === memberProject.id)!;
      tamperedProject.assets = {
        ...tamperedProject.assets,
        github: 'https://evil.example/seed-project',
      };
      expect(
        authorizeWorkspaceMutation(workspace, assetsTamper, {
          id: 'member-student3',
          name: 'Student 3',
          accessRole: 'STUDENT_RA',
          isAdmin: false,
        }).ok
      ).toBe(false);
    }

    const todo = workspace.weeklyTodos?.[0];
    if (todo) {
      const selfAccept = structuredClone(workspace);
      selfAccept.weeklyTodos![0].acceptanceStatus = 'ACCEPTED';
      expect(
        authorizeWorkspaceMutation(workspace, selfAccept, {
          id: todo.memberId,
          name: 'Owner',
          accessRole: 'STUDENT_RA',
          isAdmin: false,
        }).ok
      ).toBe(false);

      const selfSubmit = structuredClone(workspace);
      selfSubmit.weeklyTodos![0].acceptanceStatus = 'SUBMITTED';
      expect(
        authorizeWorkspaceMutation(workspace, selfSubmit, {
          id: todo.memberId,
          name: 'Owner',
          accessRole: 'STUDENT_RA',
          isAdmin: false,
        }).ok
      ).toBe(true);

      const peerBase = structuredClone(workspace);
      peerBase.allowPeerAcceptance = true;
      const peerMode = structuredClone(peerBase);
      const peerTodo = peerMode.weeklyTodos!.find((item) => item.memberId !== 'member-student3');
      if (peerTodo) peerTodo.acceptanceStatus = 'ACCEPTED';
      expect(
        authorizeWorkspaceMutation(peerBase, peerMode, {
          id: 'member-student3',
          name: 'Student 3',
          accessRole: 'STUDENT_RA',
          isAdmin: false,
        }).ok
      ).toBe(true);
    }

    const request = workspace.directRequests?.find(
      (item) => item.senderId === 'member-student1' && item.replies.length > 0
    );
    if (request) {
      const tampered = structuredClone(workspace);
      const target = tampered.directRequests!.find((r) => r.id === request.id)!;
      target.replies[0].content = 'forged';
      expect(
        authorizeWorkspaceMutation(workspace, tampered, {
          id: request.recipientId,
          name: 'Recipient',
          accessRole: 'STUDENT_RA',
          isAdmin: false,
        }).ok
      ).toBe(false);
    }

    const svTamper = structuredClone(workspace);
    const me = svTamper.members.find((m) => m.id === 'member-student2')!;
    me.sessionVersion = 99;
    expect(
      authorizeWorkspaceMutation(workspace, svTamper, {
        id: 'member-student2',
        name: 'Student 2',
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);
  });

  it('merges independent local/server edits and keeps the changed side on delete/edit', () => {
    const base = getDefaultWorkspaceData();
    const local = structuredClone(base);
    const server = structuredClone(base);
    const taskId = base.tasks[0].id;

    local.tasks[0].title = 'Local title';
    server.tasks[0].progress = 77;
    const merged = mergeWorkspaceData(base, local, server);
    const mergedTask = merged.data.tasks.find((t) => t.id === taskId)!;
    expect(mergedTask.title).toBe('Local title');
    expect(mergedTask.progress).toBe(77);
    expect(merged.conflicts.length).toBe(0);

    const localDelete = structuredClone(base);
    localDelete.tasks = localDelete.tasks.filter((t) => t.id !== taskId);
    const serverEdit = structuredClone(base);
    serverEdit.tasks[0].title = 'Server kept';
    const deleteMerge = mergeWorkspaceData(base, localDelete, serverEdit);
    expect(deleteMerge.data.tasks.find((t) => t.id === taskId)?.title).toBe('Server kept');
    expect(deleteMerge.conflicts.length).toBe(1);
  });

  it('records an append-only audit event without PIN material', async () => {
    const admin = await authenticateAdminPassword('admin888');
    const state = await getPublicWorkspaceState();
    const snapshot = structuredClone(state.data) as LabWorkspaceData;
    snapshot.tasks[0].title = 'Audited title';

    const res = await PUT(
      new NextRequest('http://localhost:3000/api/labflow', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `labflow_admin_session=${admin.token}`,
        },
        body: JSON.stringify({ data: snapshot, expectedRevision: state.revision }),
      })
    );
    expect(res.status).toBe(200);

    const events = await getAuditEvents(20);
    expect(events.some((event) => event.entityType === 'task')).toBe(true);
    expect(events.some((event) => event.actorName === 'Admin')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('sha256$');
  });

  it('changes a member PIN server-side and rejects the old PIN', async () => {
    const before = await authenticateMemberPin('member-student2', '2468');
    expect(before.token).toBeTruthy();
    const changed = await changeMemberPin('member-student2', '2468', '1357');
    expect(changed.ok).toBe(true);
    expect(await getMemberBySession(before.token)).toBeNull();
    expect((await authenticateMemberPin('member-student2', '2468')).ok).toBe(false);
    expect((await authenticateMemberPin('member-student2', '1357')).ok).toBe(true);
  });

  it('lets an admin reset a member PIN and revokes that member session', async () => {
    const admin = await authenticateAdminPassword('admin888');
    expect(admin.valid).toBe(true);
    const denied = await resetMemberPinRoute(
      new NextRequest('http://localhost:3000/api/auth/member/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: 'member-student3', newPin: '4321' }),
      })
    );
    expect(denied.status).toBe(403);

    const res = await resetMemberPinRoute(
      new NextRequest('http://localhost:3000/api/auth/member/reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `labflow_admin_session=${admin.token}`,
        },
        body: JSON.stringify({ memberId: 'member-student3', newPin: '4321' }),
      })
    );
    expect(res.status).toBe(200);
    const login = await authenticateMemberPin('member-student3', '4321');
    expect(login.ok).toBe(true);
    expect(login.token).toBeTruthy();
  });

  it('rotates the session secret on admin password change', async () => {
    const before = await authenticateAdminPassword('admin888');
    expect(before.valid).toBe(true);
    const previousEnv = process.env.LABFLOW_SESSION_SECRET;
    process.env.LABFLOW_SESSION_SECRET = 'env-secret-for-rotation-test';
    await changeAdminPassword('new-admin-pass');
    expect(await isAdminSessionValid(before.token)).toBe(false);
    expect((await authenticateAdminPassword('new-admin-pass')).valid).toBe(true);
    if (previousEnv === undefined) delete process.env.LABFLOW_SESSION_SECRET;
    else process.env.LABFLOW_SESSION_SECRET = previousEnv;
  });

  it('keeps sessionVersion server-managed and protects peer reviews/replies', () => {
    const base = getDefaultWorkspaceData();
    const actor = (id: string, accessRole: 'STUDENT_RA' | 'SYS_ADMIN' | 'PROJECT_LEAD' = 'STUDENT_RA') => ({
      id,
      name: id,
      accessRole,
      isAdmin: false,
    });

    const createdWithVersion = structuredClone(base);
    createdWithVersion.members.push({
      ...base.members[0],
      id: 'member-created',
      sessionVersion: 7,
    });
    expect(
      authorizeWorkspaceMutation(base, createdWithVersion, actor('member-sys', 'SYS_ADMIN')).ok
    ).toBe(false);

    const pinBase = structuredClone(base);
    const pinTarget = pinBase.members.find((member) => member.id === 'member-student2')!;
    pinTarget.pin = 'sha256$old$deadbeef';
    const pinNext = structuredClone(pinBase);
    pinNext.members.find((member) => member.id === 'member-student2')!.pin =
      'sha256$new$deadbeef';
    expect(
      authorizeWorkspaceMutation(pinBase, pinNext, actor('member-sys', 'SYS_ADMIN')).ok
    ).toBe(false);

    const request = base.directRequests?.find((item) => item.id === 'req-demo-1');
    expect(request).toBeTruthy();
    const withReply = structuredClone(base);
    const target = withReply.directRequests!.find((item) => item.id === 'req-demo-1')!;
    target.replies = [
      {
        id: 'reply-other',
        authorId: 'member-student3',
        content: 'peer reply',
        createdAt: new Date().toISOString(),
      },
    ];

    const deletedReply = structuredClone(withReply);
    deletedReply.directRequests!.find((item) => item.id === 'req-demo-1')!.replies = [];
    expect(
      authorizeWorkspaceMutation(withReply, deletedReply, actor('member-student1')).ok
    ).toBe(false);

    const retimedReply = structuredClone(withReply);
    retimedReply.directRequests!.find((item) => item.id === 'req-demo-1')!.replies[0].createdAt =
      '2000-01-01T00:00:00.000Z';
    expect(
      authorizeWorkspaceMutation(withReply, retimedReply, actor('member-student1')).ok
    ).toBe(false);

    const peerBase = structuredClone(base);
    peerBase.allowPeerAcceptance = true;
    const peerEdit = structuredClone(peerBase);
    const peerTodo = peerEdit.weeklyTodos!.find((item) => item.memberId === 'member-student2')!;
    peerTodo.title = 'rewritten by a peer';
    expect(
      authorizeWorkspaceMutation(peerBase, peerEdit, actor('member-student3')).ok
    ).toBe(false);

    const peerAccept = structuredClone(peerBase);
    const acceptedTodo = peerAccept.weeklyTodos!.find(
      (item) => item.memberId === 'member-student2'
    )!;
    acceptedTodo.acceptanceStatus = 'ACCEPTED';
    acceptedTodo.acceptedById = 'member-student3';
    acceptedTodo.done = true;
    acceptedTodo.notes = 'peer review complete';
    expect(
      authorizeWorkspaceMutation(peerBase, peerAccept, actor('member-student3')).ok
    ).toBe(true);

    const signedBase = structuredClone(base);
    const signedTodo = signedBase.weeklyTodos!.find(
      (item) => item.memberId === 'member-student2'
    )!;
    signedTodo.acceptanceStatus = 'ACCEPTED';
    signedTodo.acceptedById = 'member-postdoc';
    signedTodo.done = true;
    const rewrittenSignature = structuredClone(signedBase);
    const rewrittenTodo = rewrittenSignature.weeklyTodos!.find(
      (item) => item.id === signedTodo.id
    )!;
    rewrittenTodo.acceptedById = 'member-student2';
    expect(
      authorizeWorkspaceMutation(signedBase, rewrittenSignature, actor('member-student2')).ok
    ).toBe(false);

    const piTodoBase = structuredClone(base);
    piTodoBase.weeklyTodos!.push({
      ...base.weeklyTodos![0],
      id: 'todo-for-pi',
      memberId: 'member-pi',
      acceptanceStatus: 'PENDING',
    });
    const piTodoNext = structuredClone(piTodoBase);
    const piTodo = piTodoNext.weeklyTodos!.find((item) => item.id === 'todo-for-pi')!;
    piTodo.acceptanceStatus = 'ACCEPTED';
    piTodo.acceptedById = 'member-student1';
    piTodo.done = true;
    expect(
      authorizeWorkspaceMutation(
        piTodoBase,
        piTodoNext,
        actor('member-student1', 'PROJECT_LEAD')
      ).ok
    ).toBe(false);

    const taskSyncBase = structuredClone(base);
    const syncTask = taskSyncBase.tasks[0];
    syncTask.leadAuthor = taskSyncBase.members.find(
      (member) => member.id === 'member-student3'
    )!;
    syncTask.visibility = 'PUBLIC';
    const syncTodo = taskSyncBase.weeklyTodos!.find(
      (item) => item.memberId === 'member-student2'
    )!;
    syncTodo.taskId = syncTask.id;
    syncTodo.checklistItemId = 'c1';
    const taskSyncNext = structuredClone(taskSyncBase);
    const syncedTodo = taskSyncNext.weeklyTodos!.find((item) => item.id === syncTodo.id)!;
    syncedTodo.title = 'synced from task checklist';
    syncedTodo.done = true;
    syncedTodo.acceptanceStatus = 'SUBMITTED';
    expect(
      authorizeWorkspaceMutation(taskSyncBase, taskSyncNext, actor('member-student3')).ok
    ).toBe(true);
  });

  it('hides literature items linked to projects the viewer cannot see', () => {
    const base = getDefaultWorkspaceData();
    const hiddenProject = base.projects.find(
      (project) =>
        project.leadAuthorId !== 'member-student2' &&
        project.piId !== 'member-student2' &&
        !project.memberIds?.includes('member-student2')
    )!;
    hiddenProject.visibility = 'PI_ONLY';
    const pi = base.members.find((member) => member.id === 'member-pi')!;
    base.tasks.push({
      ...base.tasks[0],
      id: 'task-hidden-literature',
      projectId: hiddenProject.id,
      visibility: 'PI_ONLY',
      leadAuthor: pi,
      pi,
    });
    const item = (id: string, projectId?: string, taskId?: string) => ({
      id,
      title: id,
      authors: 'Author',
      tags: [],
      addedById: 'member-student1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      projectId,
      taskId,
    });
    base.literatureItems = [
      item('lit-hidden', hiddenProject.id),
      item('lit-open'),
      item('lit-hidden-task', undefined, 'task-hidden-literature'),
    ];
    const visible = filterWorkspaceForViewer(base, {
      id: 'member-student2',
      accessRole: 'STUDENT_RA',
      isAdmin: false,
    });
    expect(visible.literatureItems?.map((entry) => entry.id)).toEqual(['lit-open']);
  });

  it('rejects literature links to projects the caller cannot see', () => {
    const current = getDefaultWorkspaceData();
    current.projects.push({
      ...current.projects[0],
      id: 'proj-hidden-literature',
      title: 'Hidden literature project',
      visibility: 'PI_ONLY',
      memberIds: [],
      leadAuthorId: 'member-pi',
      piId: 'member-pi',
    });
    const next = structuredClone(current);
    next.literatureItems = [
      {
        id: 'lit-hidden-link',
        title: 'Hidden link',
        authors: 'Author',
        tags: [],
        projectId: 'proj-hidden-literature',
        addedById: 'member-student2',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const result = authorizeWorkspaceMutation(current, next, {
      id: 'member-student2',
      name: 'Student 2',
      accessRole: 'STUDENT_RA',
      isAdmin: false,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('cannot see');
  });

  it('keeps hidden entities when an incoming item reuses their id', () => {
    const base = getDefaultWorkspaceData();
    const hiddenProject = base.projects.find(
      (project) =>
        project.leadAuthorId !== 'member-student2' &&
        project.piId !== 'member-student2' &&
        !project.memberIds?.includes('member-student2')
    )!;
    hiddenProject.visibility = 'PI_ONLY';
    const hiddenTask = {
      ...base.tasks[0],
      id: 'task-hidden-collision',
      projectId: hiddenProject.id,
      title: 'Hidden server copy',
    };
    base.tasks.push(hiddenTask);
    const viewer = { id: 'member-student2', accessRole: 'STUDENT_RA', isAdmin: false };
    const visible = filterWorkspaceForViewer(base, viewer);
    const incoming = structuredClone(visible);
    incoming.tasks.push({
      ...visible.tasks[0],
      id: hiddenTask.id,
      title: 'Hijacked client copy',
    });
    const merged = mergeHiddenWorkspaceForViewer(base, incoming, viewer);
    expect(merged.tasks.find((task) => task.id === hiddenTask.id)?.title).toBe(
      'Hidden server copy'
    );
  });

  it('rejects duplicate entity ids before role authorization runs', () => {
    const base = getDefaultWorkspaceData();
    const actor = (id: string) => ({
      id,
      name: id,
      accessRole: 'STUDENT_RA' as const,
      isAdmin: false,
    });
    const duplicate = structuredClone(base);
    const real = duplicate.members.find((member) => member.id === 'member-student2')!;
    duplicate.members = [
      { ...real, accessRole: 'SYS_ADMIN', nameEn: 'Shadow Admin' },
      ...duplicate.members,
    ];
    const result = authorizeWorkspaceMutation(
      base,
      duplicate,
      actor('member-student2')
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('duplicate entity ids');

    const duplicateTask = structuredClone(base);
    duplicateTask.tasks = [
      { ...duplicateTask.tasks[0], id: duplicateTask.tasks[1].id, title: 'shadow' },
      ...duplicateTask.tasks,
    ];
    expect(
      authorizeWorkspaceMutation(base, duplicateTask, actor('member-student1')).ok
    ).toBe(false);

    const missingId = structuredClone(base);
    missingId.tasks[0].id = '';
    expect(
      authorizeWorkspaceMutation(base, missingId, actor('member-student1')).ok
    ).toBe(false);

    const duplicateReply = structuredClone(base);
    const request = (duplicateReply.directRequests || []).find(
      (item) => item.replies.length > 0
    )!;
    request.replies = [request.replies[0], { ...request.replies[0] }];
    expect(
      authorizeWorkspaceMutation(base, duplicateReply, actor('member-student1')).ok
    ).toBe(false);

    const whitespaceId = structuredClone(base);
    whitespaceId.literatureItems = [
      {
        id: ' lit-whitespace ',
        title: 'Whitespace',
        authors: 'Author',
        tags: [],
        addedById: 'member-student1',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    expect(
      authorizeWorkspaceMutation(base, whitespaceId, actor('member-student1')).ok
    ).toBe(false);

    const duplicateLogic = structuredClone(base);
    duplicateLogic.tasks[0].logicTree = {
      id: 'logic-root',
      label: 'Root',
      nodeType: 'goal',
      status: 'todo',
      children: [
        { id: 'logic-dup', label: 'A', nodeType: 'method', status: 'todo', children: [] },
        { id: 'logic-dup', label: 'B', nodeType: 'method', status: 'todo', children: [] },
      ],
    };
    expect(
      authorizeWorkspaceMutation(base, duplicateLogic, actor('member-student1')).ok
    ).toBe(false);

    const malformedLogic = structuredClone(base);
    malformedLogic.tasks[0].logicTree = {
      id: 'logic-root',
      label: 'Root',
      nodeType: 'goal',
      status: 'todo',
      children: {} as unknown as [],
    };
    expect(() =>
      authorizeWorkspaceMutation(base, malformedLogic, actor('member-student1'))
    ).not.toThrow();
    expect(
      authorizeWorkspaceMutation(base, malformedLogic, actor('member-student1')).ok
    ).toBe(false);

    const projectLinks = structuredClone(base);
    projectLinks.projects[0].assets = {
      ...projectLinks.projects[0].assets,
      customLinks: [
        { id: 'same-project-link', label: 'A', url: 'https://a.example' },
        { id: 'same-project-link', label: 'B', url: 'https://b.example' },
      ],
    };
    expect(
      authorizeWorkspaceMutation(base, projectLinks, actor('member-student1')).ok
    ).toBe(false);
  });

  it('rejects self role changes that would alter digest privileges', () => {
    const base = getDefaultWorkspaceData();
    const next = structuredClone(base);
    const student = next.members.find((member) => member.id === 'member-student2')!;
    student.role = 'PI';
    const result = authorizeWorkspaceMutation(base, next, {
      id: 'member-student2',
      name: 'Student 2',
      accessRole: 'STUDENT_RA',
      isAdmin: false,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('role');
  });
});
