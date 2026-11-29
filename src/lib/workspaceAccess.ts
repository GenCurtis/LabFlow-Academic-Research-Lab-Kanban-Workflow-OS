import type { AccessRole, LabMember, LabWorkspaceData, ProjectSnapshot } from '@/types';
import { canViewDirectRequest } from '@/utils/directRequests';
import { canViewProject, canViewTask } from '@/utils/rbac';
import { hashProjectSnapshot } from '@/lib/projectSnapshot';

export interface Viewer {
  id: string;
  accessRole: string;
  isAdmin: boolean;
}

function emptyWorkspaceForAnonymous(data: LabWorkspaceData): LabWorkspaceData {
  return {
    ...data,
    tasks: [],
    projects: [],
    resources: [],
    resourceMovements: [],
    literatureItems: [],
    weeklyTodos: [],
    directRequests: [],
    members: data.members.map((member) => {
      const clean = { ...member, email: '' };
      delete clean.pin;
      delete clean.sessionVersion;
      return clean;
    }),
  };
}

/**
 * Read-side projection. Anonymous callers get the member directory (needed by
 * AccountGate) but no task/project/request content. Authenticated callers get
 * only what the existing RBAC visibility functions allow them to see.
 */
export function filterWorkspaceForViewer(
  data: LabWorkspaceData,
  viewer: Viewer | null
): LabWorkspaceData {
  if (!viewer) return emptyWorkspaceForAnonymous(data);
  const stripSessionVersion = (member?: LabMember): LabMember | undefined => {
    if (!member) return member;
    const clean = { ...member };
    delete clean.pin;
    delete clean.sessionVersion;
    return clean;
  };
  if (viewer.isAdmin) {
    return {
      ...data,
      members: data.members.map((member) => stripSessionVersion(member) as LabMember),
      tasks: data.tasks.map((task) => ({
        ...task,
        leadAuthor: stripSessionVersion(task.leadAuthor) as LabMember,
        pi: stripSessionVersion(task.pi) as LabMember,
      })),
    };
  }

  const role = viewer.accessRole as AccessRole;
  const projects = data.projects.filter((project) =>
    canViewProject(project, viewer.id, role, false)
  );
  const visibleProjectIds = new Set(projects.map((project) => project.id));
  const tasks = data.tasks.filter(
    (task) =>
      canViewTask(task, viewer.id, role, false, data.projects) &&
      (!task.projectId ||
        task.projectId === 'proj-general' ||
        visibleProjectIds.has(task.projectId))
  );
  const visibleTaskIds = new Set(tasks.map((task) => task.id));
  const directRequests = (data.directRequests || []).filter((request) =>
    canViewDirectRequest(request, viewer.id, 'PUBLIC_LAB')
  );
  const canSeeTeamTodos =
    Boolean(data.allowPeerAcceptance) ||
    viewer.accessRole === 'ADMIN_PI' ||
    viewer.accessRole === 'SYS_ADMIN' ||
    viewer.accessRole === 'PROJECT_LEAD';
  const leadingProjectIds = new Set(
    projects
      .filter(
        (project) =>
          project.leadAuthorId === viewer.id || project.piId === viewer.id
      )
      .map((project) => project.id)
  );
  const piTaskIds = new Set(
    tasks.filter((task) => task.pi?.id === viewer.id).map((task) => task.id)
  );
  const weeklyTodos = canSeeTeamTodos
    ? data.weeklyTodos || []
    : (data.weeklyTodos || []).filter(
        (todo) =>
          todo.memberId === viewer.id ||
          (todo.projectId && leadingProjectIds.has(todo.projectId)) ||
          (todo.taskId && piTaskIds.has(todo.taskId))
      );

  const redactTaskMember = (member?: LabMember): LabMember | undefined => {
    if (!member) return member;
    const clean = { ...member };
    clean.email = '';
    delete clean.pin;
    delete clean.sessionVersion;
    return clean;
  };

  return {
    ...data,
    tasks: tasks.map((task) => ({
      ...task,
      leadAuthor: redactTaskMember(task.leadAuthor) as LabMember,
      pi: redactTaskMember(task.pi) as LabMember,
    })),
    projects,
    directRequests,
    weeklyTodos,
    literatureItems: (data.literatureItems || []).filter((item) => {
      if (
        item.projectId &&
        item.projectId !== 'proj-general' &&
        !visibleProjectIds.has(item.projectId)
      ) {
        return false;
      }
      if (item.taskId && !visibleTaskIds.has(item.taskId)) return false;
      return true;
    }),
    members: data.members.map((member) => {
      const clean = { ...member };
      delete clean.pin;
      delete clean.sessionVersion;
      if (member.id !== viewer.id && viewer.accessRole !== 'SYS_ADMIN') clean.email = '';
      return clean;
    }),
  };
}

/**
 * Restores fields that were intentionally blanked in the read projection so an
 * unchanged member does not look modified to the write-side diff.
 */
export function restorePrivateMemberFields(
  current: LabWorkspaceData,
  incoming: LabWorkspaceData,
  viewer: Viewer
): LabWorkspaceData {
  if (viewer.isAdmin) return incoming;
  const currentById = new Map(current.members.map((member) => [member.id, member]));
  return {
    ...incoming,
    members: incoming.members.map((member) => {
      const existing = currentById.get(member.id);
      if (!existing || member.id === viewer.id) return member;
      if (viewer.accessRole === 'SYS_ADMIN') return member;
      return { ...member, email: existing.email };
    }),
  };
}

/**
 * The client only receives a filtered workspace. On save, re-attach entities
 * the caller cannot see so a filtered snapshot never deletes hidden data.
 */
export function filterProjectSnapshotForViewer(
  snapshot: ProjectSnapshot,
  viewer: Viewer
): ProjectSnapshot & { viewerFiltered?: boolean; filteredHash?: string } {
  if (viewer.isAdmin) return snapshot;
  const role = viewer.accessRole as AccessRole;
  const project = snapshot.payload.project;
  const tasks = snapshot.payload.tasks.filter((task) =>
    canViewTask(task, viewer.id, role, false, [project])
  );
  const filteredPayload = {
    ...snapshot.payload,
    tasks,
  };
  const viewerFiltered = tasks.length !== snapshot.payload.tasks.length;
  const visibleMemberIds = new Set<string>([
    snapshot.payload.project.leadAuthorId,
    snapshot.payload.project.piId,
    ...(snapshot.payload.project.memberIds || []),
  ]);
  for (const task of tasks) {
    if (task.leadAuthor?.id) visibleMemberIds.add(task.leadAuthor.id);
    if (task.pi?.id) visibleMemberIds.add(task.pi.id);
  }
  filteredPayload.members = snapshot.payload.members.filter((member) =>
    visibleMemberIds.has(member.id)
  );
  return {
    ...snapshot,
    viewerFiltered,
    // `hash`/`valid` always describe the full stored payload. When tasks are
    // hidden, `filteredHash` is the hash of the payload actually returned.
    filteredHash: viewerFiltered ? hashProjectSnapshot(filteredPayload) : undefined,
    payload: filteredPayload,
  };
}

/**
 * The client only receives a filtered workspace. On save, re-attach entities
 * the caller cannot see so a filtered snapshot never deletes hidden data.
 */
export function mergeHiddenWorkspaceForViewer(
  current: LabWorkspaceData,
  incoming: LabWorkspaceData,
  viewer: Viewer
): LabWorkspaceData {
  if (viewer.isAdmin) return incoming;

  const visibleWorkspace = filterWorkspaceForViewer(current, viewer);
  const visibleProjectIds = new Set(visibleWorkspace.projects.map((item) => item.id));
  const visibleTaskIds = new Set(visibleWorkspace.tasks.map((item) => item.id));
  const visibleRequestIds = new Set(
    (visibleWorkspace.directRequests || []).map((item) => item.id)
  );
  const visibleTodoIds = new Set((visibleWorkspace.weeklyTodos || []).map((item) => item.id));
  const visibleLiteratureIds = new Set(
    (visibleWorkspace.literatureItems || []).map((item) => item.id)
  );

  const hiddenTaskIds = new Set(
    current.tasks.filter((task) => !visibleTaskIds.has(task.id)).map((task) => task.id)
  );
  const hiddenProjectIds = new Set(
    current.projects
      .filter((project) => !visibleProjectIds.has(project.id))
      .map((project) => project.id)
  );
  const hiddenRequestIds = new Set(
    (current.directRequests || [])
      .filter((request) => !visibleRequestIds.has(request.id))
      .map((request) => request.id)
  );
  const hiddenTodoIds = new Set(
    (current.weeklyTodos || [])
      .filter((todo) => !visibleTodoIds.has(todo.id))
      .map((todo) => todo.id)
  );
  const hiddenLiteratureIds = new Set(
    (current.literatureItems || [])
      .filter((item) => !visibleLiteratureIds.has(item.id))
      .map((item) => item.id)
  );

  // If the client reuses the id of an entity it cannot see, the server copy
  // wins. Otherwise a guessed id could overwrite hidden data.
  const tasks = [
    ...(incoming.tasks || []).filter((task) => !hiddenTaskIds.has(task.id)),
    ...current.tasks.filter((task) => hiddenTaskIds.has(task.id)),
  ];
  const projects = [
    ...(incoming.projects || []).filter((project) => !hiddenProjectIds.has(project.id)),
    ...current.projects.filter((project) => hiddenProjectIds.has(project.id)),
  ];
  const directRequests = [
    ...(incoming.directRequests || []).filter(
      (request) => !hiddenRequestIds.has(request.id)
    ),
    ...(current.directRequests || []).filter((request) =>
      hiddenRequestIds.has(request.id)
    ),
  ];
  const weeklyTodos = [
    ...(incoming.weeklyTodos || []).filter((todo) => !hiddenTodoIds.has(todo.id)),
    ...(current.weeklyTodos || []).filter((todo) => hiddenTodoIds.has(todo.id)),
  ];
  const literatureItems = [
    ...(incoming.literatureItems || []).filter(
      (item) => !hiddenLiteratureIds.has(item.id)
    ),
    ...(current.literatureItems || []).filter((item) =>
      hiddenLiteratureIds.has(item.id)
    ),
  ];

  return {
    ...incoming,
    tasks,
    projects,
    directRequests,
    weeklyTodos,
    literatureItems,
  };
}
