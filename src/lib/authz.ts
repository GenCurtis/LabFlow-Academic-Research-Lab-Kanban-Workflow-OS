import type { AccessRole, LabMember, LabResource, LabWorkspaceData, ProjectItem } from '@/types';
import type { AuditActor } from '@/lib/audit';
import {
  ACCESS_ROLE_RANK,
  canAdvanceToStage,
  canAssignAccessRole,
  canDeleteTask,
  canEditTask,
  canViewProject,
  canViewTask,
  deriveAccessRole,
} from '@/utils/rbac';
import { findDuplicateIds } from '@/lib/workspaceSanitize';

export type WorkspaceActor = AuditActor;

export interface AuthorizationResult {
  ok: boolean;
  error?: string;
}

function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!value || typeof value !== 'object') return value;
  const record = { ...(value as Record<string, unknown>) };
  delete record.pin;
  delete record.hasPin;
  delete record.sessionVersion;
  delete record.createdAt;
  delete record.updatedAt;
  return record;
}

function fingerprint(value: unknown): string {
  return JSON.stringify(stripSecrets(value));
}

function collection<T extends { id: string }>(value: T[] | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function diffById<T extends { id: string }>(
  before: T[] | undefined,
  after: T[] | undefined
): { created: T[]; updated: Array<{ before: T; after: T }>; deleted: T[] } {
  const beforeMap = new Map(collection(before).map((item) => [item.id, item]));
  const afterMap = new Map(collection(after).map((item) => [item.id, item]));
  const created: T[] = [];
  const updated: Array<{ before: T; after: T }> = [];
  const deleted: T[] = [];

  afterMap.forEach((item, id) => {
    const previous = beforeMap.get(id);
    if (!previous) created.push(item);
    else if (fingerprint(previous) !== fingerprint(item)) {
      updated.push({ before: previous, after: item });
    }
  });
  beforeMap.forEach((item, id) => {
    if (!afterMap.has(id)) deleted.push(item);
  });
  return { created, updated, deleted };
}

function deny(reason: string): AuthorizationResult {
  return { ok: false, error: `FORBIDDEN: ${reason}` };
}

const MEMBER_NAME_MAX = 80;
const MEMBER_TITLE_MAX = 120;
const AVATAR_MAX_LENGTH = 512_000;
const AVATAR_PATTERN = /^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Profile fields members (and managers) write through workspace sync get the
 * same limits registration applies. Avatars must be inline images: a remote
 * URL would be fetched by every viewer's browser and leak who looked at it.
 */
function validateMemberProfile(
  member: LabMember,
  previous: LabMember | undefined,
  members: LabMember[]
): string | null {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  if (text(member.nameZh).length > MEMBER_NAME_MAX || text(member.nameEn).length > MEMBER_NAME_MAX) {
    return `member ${member.id} name exceeds ${MEMBER_NAME_MAX} characters`;
  }
  if (text(member.titleZh).length > MEMBER_TITLE_MAX || text(member.titleEn).length > MEMBER_TITLE_MAX) {
    return `member ${member.id} title exceeds ${MEMBER_TITLE_MAX} characters`;
  }
  const email = text(member.email).trim().toLowerCase();
  if (email !== text(previous?.email).trim().toLowerCase()) {
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
      return `member ${member.id} email is not a valid address`;
    }
    const taken = members.some(
      (other) => other.id !== member.id && text(other.email).trim().toLowerCase() === email
    );
    if (taken) return `email ${email} already belongs to another member`;
  }
  const avatar = text(member.avatar);
  if (avatar !== text(previous?.avatar) && avatar) {
    if (avatar.length > AVATAR_MAX_LENGTH || !AVATAR_PATTERN.test(avatar)) {
      return `member ${member.id} avatar must be an inline image (data:image/...) under 500 KB`;
    }
  }
  return null;
}

function isElevatedRole(role: string | undefined): boolean {
  return role === 'ADMIN_PI' || role === 'SYS_ADMIN';
}

function canManageSharedSettings(actor: WorkspaceActor): boolean {
  return actor.isAdmin || actor.accessRole === 'SYS_ADMIN';
}

function canParticipateInRequest(
  request: { senderId?: string; recipientId?: string },
  actor: WorkspaceActor
): boolean {
  return (
    actor.isAdmin ||
    request.senderId === actor.id ||
    request.recipientId === actor.id
  );
}

/**
 * Server-side authorization for a whole-workspace PUT. The client may send a
 * complete snapshot, so only entities whose fingerprint actually changed are
 * checked. Hidden collections are intentionally not filtered here yet; this
 * function prevents unauthorized writes and privilege escalation.
 */
export function authorizeWorkspaceMutation(
  current: LabWorkspaceData,
  next: LabWorkspaceData,
  actor: WorkspaceActor
): AuthorizationResult {
  const duplicateIds = findDuplicateIds(next);
  if (duplicateIds.length > 0) {
    return deny(`duplicate entity ids are not allowed (${duplicateIds.slice(0, 3).join(', ')})`);
  }
  if (actor.isAdmin) return { ok: true };

  const role = actor.accessRole as AccessRole;
  const roleRank = ACCESS_ROLE_RANK[role] || 0;

  // --- Members / roles -----------------------------------------------------
  for (const member of next.members) {
    const previous = current.members.find((item) => item.id === member.id);
    // Public GET never returns PIN hashes, so any incoming pin is tampering.
    // Enforce this before diffing: fingerprinting strips pin, which would
    // otherwise hide a pin-only change from memberDiff.updated.
    if (member.pin !== undefined && member.pin !== null) {
      return deny('PIN hashes cannot be changed through workspace sync');
    }
    if (previous && previous.sessionVersion !== member.sessionVersion) {
      return deny('session version is server-managed');
    }
  }
  const memberDiff = diffById(current.members, next.members);
  for (const member of memberDiff.created) {
    if (!canManageSharedSettings(actor)) {
      return deny('only lab managers may create members through workspace sync');
    }
    if (isElevatedRole(deriveAccessRole(member as LabMember))) {
      return deny('cannot self-register an elevated access role');
    }
    if (member.sessionVersion !== undefined) {
      return deny('session version is server-managed');
    }
    const invalid = validateMemberProfile(member as LabMember, undefined, next.members);
    if (invalid) return deny(invalid);
  }
  for (const { before, after } of memberDiff.updated) {
    const isSelf = before.id === actor.id;
    if (before.sessionVersion !== after.sessionVersion) {
      return deny('session version is server-managed');
    }
    const beforeRole = deriveAccessRole(before as LabMember);
    const afterRole = deriveAccessRole(after as LabMember);
    const invalidProfile = validateMemberProfile(after as LabMember, before as LabMember, next.members);
    if (invalidProfile) return deny(invalidProfile);
    if (isSelf) {
      if (before.role !== after.role) {
        return deny('members cannot change their own role');
      }
      if (beforeRole !== afterRole) {
        return deny('members cannot change their own access role');
      }
      if (before.pin !== after.pin && after.pin !== undefined) {
        return deny('use the PIN endpoint to change a PIN');
      }
      continue;
    }
    if (!canManageSharedSettings(actor)) {
      return deny('members may only edit their own profile');
    }
    if (before.pin !== after.pin) {
      return deny('PIN hashes cannot be changed through workspace sync');
    }
    if (
      !canAssignAccessRole(
        false,
        role,
        beforeRole,
        afterRole
      )
    ) {
      return deny('role assignment exceeds your authority');
    }
  }
  for (const member of memberDiff.deleted) {
    if (!canManageSharedSettings(actor)) {
      return deny('members may not delete accounts');
    }
    if (
      !canAssignAccessRole(
        false,
        role,
        deriveAccessRole(member as LabMember),
        'STUDENT_RA'
      )
    ) {
      return deny('cannot delete an elevated account');
    }
  }

  // --- Shared configuration ------------------------------------------------
  const sharedConfigChanged =
    JSON.stringify(current.stages) !== JSON.stringify(next.stages) ||
    JSON.stringify(current.venues) !== JSON.stringify(next.venues) ||
    JSON.stringify(current.notificationSettings) !==
      JSON.stringify(next.notificationSettings) ||
    JSON.stringify(current.outreachTracks) !== JSON.stringify(next.outreachTracks) ||
    JSON.stringify(current.checklistTemplates) !==
      JSON.stringify(next.checklistTemplates) ||
    Boolean(current.allowPeerAcceptance) !== Boolean(next.allowPeerAcceptance);
  if (sharedConfigChanged && !canManageSharedSettings(actor)) {
    return deny('shared lab settings require a lab manager');
  }

  // --- Resources (members may claim/release, managers may edit metadata) ----
  const resourceDiff = diffById(current.resources, next.resources);
  if (
    (resourceDiff.created.length > 0 || resourceDiff.deleted.length > 0) &&
    !canManageSharedSettings(actor)
  ) {
    return deny('creating/deleting resources requires a lab manager');
  }
  const movementDiff = diffById(current.resourceMovements, next.resourceMovements);
  const resourceHolderId = (
    resource: Pick<LabResource, 'currentUserId' | 'currentUser'>,
    members: LabMember[]
  ): string | null => {
    if (resource.currentUserId) return resource.currentUserId;
    const name = (resource.currentUser || '').trim();
    if (!name) return null;
    const matches = members.filter(
      (member) => member.nameEn === name || member.nameZh === name
    );
    return matches.length === 1 ? matches[0].id : null;
  };
  const actorNextName =
    next.members.find((member) => member.id === actor.id)?.nameEn ||
    next.members.find((member) => member.id === actor.id)?.nameZh ||
    actor.name;
  const claimFields = new Set([
    'currentUser',
    'currentUserId',
    'currentJob',
    'status',
    'remainingHours',
    'vramUtilPercent',
    'updatedAt',
  ]);
  const validHours = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 720;
  const validVram = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

  // Guest accounts (visiting scholars) can see shared instruments but may not
  // occupy them; otherwise any invited guest could tie up every idle GPU.
  if (
    role === 'AUDITOR_GUEST' &&
    (resourceDiff.updated.length > 0 || movementDiff.created.length > 0)
  ) {
    return deny('guest accounts cannot claim or release lab resources');
  }

  for (const { before, after } of resourceDiff.updated) {
    if (canManageSharedSettings(actor)) continue;
    const changedKeys = Object.keys({ ...before, ...after }).filter(
      (key) =>
        fingerprint((before as unknown as Record<string, unknown>)[key]) !==
        fingerprint((after as unknown as Record<string, unknown>)[key])
    );
    if (changedKeys.some((key) => !claimFields.has(key))) {
      return deny(`cannot edit resource metadata for ${before.id}`);
    }
    const beforeHolderId = resourceHolderId(before, current.members);
    if (beforeHolderId && beforeHolderId !== actor.id) {
      return deny(`resource ${before.id} is held by another member`);
    }
    if (after.currentUserId && after.currentUserId !== actor.id) {
      return deny(`cannot assign resource ${before.id} to another member`);
    }
    if (after.currentUser && after.currentUser !== actorNextName) {
      return deny(`cannot assign resource ${before.id} to another display name`);
    }
    if (after.remainingHours !== undefined && !validHours(after.remainingHours)) {
      return deny(`resource ${before.id} remaining hours are out of range`);
    }
    if (after.vramUtilPercent !== undefined && !validVram(after.vramUtilPercent)) {
      return deny(`resource ${before.id} VRAM utilization is out of range`);
    }

    if (before.status !== after.status) {
      const canOccupy =
        (before.status === 'IDLE' && !beforeHolderId) ||
        (before.status === 'RESERVED' && beforeHolderId === actor.id);
      if (canOccupy && after.status === 'OCCUPIED') {
        if (after.currentUserId !== actor.id) {
          return deny(`claim must bind resource ${before.id} to your member id`);
        }
        if (!validHours(after.remainingHours)) {
          return deny(`claim must set resource ${before.id} hours (0-720)`);
        }
      } else if (after.status === 'IDLE') {
        if (beforeHolderId !== actor.id) {
          return deny(`resource ${before.id} is not held by this member`);
        }
        if (after.currentUser || after.currentUserId) {
          return deny(`release must clear the holder for ${before.id}`);
        }
        if (
          Number(after.remainingHours || 0) !== 0 ||
          Number(after.vramUtilPercent || 0) !== 0
        ) {
          return deny(`release must zero resource ${before.id} accounting`);
        }
      } else {
        return deny(`cannot set resource ${before.id} to ${after.status}`);
      }
      const expectedType = after.status === 'OCCUPIED' ? 'CLAIM' : 'RELEASE';
      const matchingMovements = movementDiff.created.filter(
        (movement) =>
          movement.resourceId === before.id && movement.type === expectedType
      );
      if (matchingMovements.length !== 1) {
        return deny(
          `resource ${before.id} status change requires exactly one ${expectedType} movement`
        );
      }
    } else {
      if (
        before.currentUser !== after.currentUser ||
        before.currentUserId !== after.currentUserId
      ) {
        return deny('use claim/release to change a resource holder');
      }
      if (
        before.remainingHours !== after.remainingHours ||
        before.vramUtilPercent !== after.vramUtilPercent
      ) {
        return deny('use claim/release or a manager ADJUST to change resource accounting');
      }
    }
  }

  // --- Resource movement ledger (append-only) ------------------------------
  if ((next.resourceMovements || []).length > 5000) {
    return deny('resource movement ledger is capped at 5000 entries');
  }
  const resourceIds = new Set(next.resources.map((resource) => resource.id));
  for (const movement of movementDiff.created) {
    const beforeResource = current.resources.find(
      (item) => item.id === movement.resourceId
    );
    const resource = next.resources.find((item) => item.id === movement.resourceId);
    if (!resourceIds.has(movement.resourceId) || !resource || !beforeResource) {
      return deny(`resource movement references unknown resource ${movement.resourceId}`);
    }
    if (!canManageSharedSettings(actor)) {
      if (movement.actorId !== actor.id) {
        return deny('cannot forge a resource movement actor');
      }
      if (movement.actorName !== actor.name && movement.actorName !== actorNextName) {
        return deny('cannot forge a resource movement actor name');
      }
      if (movement.type !== 'CLAIM' && movement.type !== 'RELEASE') {
        return deny('members may only record claim/release movements');
      }
      const atMs = Date.parse(movement.at);
      if (!Number.isFinite(atMs) || Math.abs(Date.now() - atMs) > 5 * 60_000) {
        return deny('resource movement timestamp must be recent');
      }
      const beforeHolderId = resourceHolderId(beforeResource, current.members);
      if (movement.type === 'CLAIM') {
        if (beforeHolderId && beforeHolderId !== actor.id) {
          return deny(`resource ${resource.id} is held by another member`);
        }
        if (
          beforeResource.status !== 'IDLE' &&
          !(beforeResource.status === 'RESERVED' && beforeHolderId === actor.id)
        ) {
          return deny(`resource ${resource.id} is not available`);
        }
        if (resource.currentUserId !== actor.id) {
          return deny(`claim must bind resource ${resource.id} to your member id`);
        }
        if (
          !validHours(movement.hoursDelta) ||
          movement.hoursDelta !== resource.remainingHours
        ) {
          return deny('claim hours must match the resource hours (0-720)');
        }
      }
      if (movement.type === 'RELEASE') {
        if (beforeHolderId !== actor.id) {
          return deny(`resource ${resource.id} is not held by this member`);
        }
        const expectedHours = -(beforeResource.remainingHours || 0);
        if (movement.hoursDelta !== expectedHours) {
          return deny('release hours must match the held resource hours');
        }
        if (
          Number(resource.remainingHours || 0) !== 0 ||
          Number(resource.vramUtilPercent || 0) !== 0
        ) {
          return deny(`release must zero resource ${resource.id} accounting`);
        }
      }
    }
  }
  if (
    !actor.isAdmin &&
    (movementDiff.updated.length > 0 || movementDiff.deleted.length > 0)
  ) {
    return deny('resource movements are append-only');
  }

  // --- Literature library (shared, owner-or-manager edits) -----------------
  const literatureDiff = diffById(current.literatureItems, next.literatureItems);
  const projectIds = new Set(next.projects.map((project) => project.id));
  const taskIds = new Set(next.tasks.map((task) => task.id));
  const canLinkProject = (projectId?: string): boolean => {
    if (!projectId || projectId === 'proj-general') return true;
    const project = next.projects.find((item) => item.id === projectId);
    if (!project) return false;
    return canManageSharedSettings(actor) || canViewProject(project, actor.id, role, false);
  };
  const canLinkTask = (taskId?: string): boolean => {
    if (!taskId) return true;
    const task = next.tasks.find((item) => item.id === taskId);
    if (!task) return false;
    if (canManageSharedSettings(actor)) return true;
    const taskProject =
      task.projectId && task.projectId !== 'proj-general'
        ? next.projects.find((project) => project.id === task.projectId)
        : undefined;
    if (taskProject && !canViewProject(taskProject, actor.id, role, false)) {
      return false;
    }
    return canViewTask(task, actor.id, role, false, next.projects);
  };
  for (const item of literatureDiff.created) {
    if (!canManageSharedSettings(actor) && item.addedById !== actor.id) {
      return deny('cannot forge a literature item author');
    }
    if (
      item.projectId &&
      item.projectId !== 'proj-general' &&
      !projectIds.has(item.projectId)
    ) {
      return deny(`literature item references unknown project ${item.projectId}`);
    }
    if (item.taskId && !taskIds.has(item.taskId)) {
      return deny(`literature item references unknown task ${item.taskId}`);
    }
    if (!canLinkProject(item.projectId) || !canLinkTask(item.taskId)) {
      return deny('literature item links to a project/task the caller cannot see');
    }
  }
  for (const { before, after } of literatureDiff.updated) {
    if (before.addedById !== after.addedById) {
      return deny('literature item ownership is immutable');
    }
    if (!canManageSharedSettings(actor) && before.addedById !== actor.id) {
      return deny(`cannot edit another member's literature item ${after.id}`);
    }
    if (
      after.projectId &&
      after.projectId !== 'proj-general' &&
      !projectIds.has(after.projectId)
    ) {
      return deny(`literature item references unknown project ${after.projectId}`);
    }
    if (after.taskId && !taskIds.has(after.taskId)) {
      return deny(`literature item references unknown task ${after.taskId}`);
    }
    if (!canLinkProject(after.projectId) || !canLinkTask(after.taskId)) {
      return deny('literature item links to a project/task the caller cannot see');
    }
  }
  for (const item of literatureDiff.deleted) {
    if (!canManageSharedSettings(actor) && item.addedById !== actor.id) {
      return deny(`cannot delete another member's literature item ${item.id}`);
    }
  }

  // --- Tasks ---------------------------------------------------------------
  const taskDiff = diffById(current.tasks, next.tasks);
  const projectById = new Map(next.projects.map((project) => [project.id, project]));
  const memberById = new Map(next.members.map((member) => [member.id, member]));
  const isProjectParticipant = (project: ProjectItem): boolean =>
    project.leadAuthorId === actor.id ||
    project.piId === actor.id ||
    (Array.isArray(project.memberIds) && project.memberIds.includes(actor.id));

  for (const task of taskDiff.created) {
    const project = projectById.get(task.projectId);
    const isGeneralProject = !task.projectId || task.projectId === 'proj-general';
    if (!project && !isGeneralProject) {
      return deny(`cannot create task outside a known project (${task.id})`);
    }
    if (project && !isProjectParticipant(project) && !canManageSharedSettings(actor)) {
      return deny(`cannot create task in project ${project.id}`);
    }
    if (!canEditTask(task, actor.id, role, false, next.projects)) {
      return deny(`cannot create task ${task.id}`);
    }
    if (task.stage === 'ACCEPTED' && !canAdvanceToStage(task.stage, role, false)) {
      return deny(`cannot create task ${task.id} as ACCEPTED`);
    }
    if (task.pi?.id) {
      if (project) {
        if (
          task.pi.id !== project.piId &&
          task.pi.id !== actor.id &&
          !actor.isAdmin
        ) {
          return deny('cannot assign an arbitrary PI to a new task');
        }
      } else if (isGeneralProject) {
        const piMember = memberById.get(task.pi.id);
        if (!piMember) {
          return deny('cannot assign an unknown PI to a general task');
        }
        if (
          task.pi.id !== actor.id &&
          deriveAccessRole(piMember) !== 'ADMIN_PI' &&
          !actor.isAdmin
        ) {
          return deny('cannot assign an arbitrary PI to a general task');
        }
      }
    }
    if (task.visibility === 'PI_ONLY') {
      return deny('only an admin can create PI-only tasks');
    }
  }
  for (const { before, after } of taskDiff.updated) {
    // Authorize against the current object, never the client's replacement.
    if (!canEditTask(before, actor.id, role, false, current.projects)) {
      return deny(`cannot edit task ${after.id}`);
    }
    const ownershipChanged =
      before.leadAuthor?.id !== after.leadAuthor?.id ||
      before.pi?.id !== after.pi?.id ||
      before.projectId !== after.projectId ||
      before.visibility !== after.visibility;
    if (ownershipChanged && !actor.isAdmin) {
      return deny(`cannot change ownership/visibility of task ${after.id}`);
    }
    if (before.stage !== after.stage && !canAdvanceToStage(after.stage, role, false)) {
      return deny(`cannot advance task ${after.id} to ${after.stage}`);
    }
  }
  for (const task of taskDiff.deleted) {
    if (!canDeleteTask(task, actor.id, role, false)) {
      return deny(`cannot delete task ${task.id}`);
    }
  }

  // --- Projects ------------------------------------------------------------
  const projectDiff = diffById(current.projects, next.projects);
  const isProjectOwner = (project: ProjectItem): boolean =>
    project.leadAuthorId === actor.id || project.piId === actor.id;
  const canContributeToProject = (project: ProjectItem): boolean =>
    isProjectOwner(project) ||
    (Array.isArray(project.memberIds) && project.memberIds.includes(actor.id));

  for (const project of projectDiff.created) {
    if (
      roleRank < ACCESS_ROLE_RANK.PROJECT_LEAD ||
      !isProjectOwner(project) ||
      project.visibility === 'PI_ONLY'
    ) {
      return deny(`cannot create project ${project.id}`);
    }
    if (project.status === 'ACCEPTED' && !actor.isAdmin) {
      return deny(`cannot create project ${project.id} as ACCEPTED`);
    }
  }
  for (const { before, after } of projectDiff.updated) {
    if (!canContributeToProject(before)) {
      return deny(`cannot edit project ${after.id}`);
    }
    const protectedProjectChange =
      before.leadAuthorId !== after.leadAuthorId ||
      before.piId !== after.piId ||
      JSON.stringify(before.memberIds || []) !== JSON.stringify(after.memberIds || []) ||
      before.visibility !== after.visibility ||
      JSON.stringify(before.assets || {}) !== JSON.stringify(after.assets || {}) ||
      before.targetVenueUrl !== after.targetVenueUrl ||
      JSON.stringify(before.handoffHistory || []) !==
        JSON.stringify(after.handoffHistory || []) ||
      JSON.stringify(before.inheritedFrom || []) !==
        JSON.stringify(after.inheritedFrom || []);
    if (protectedProjectChange && !actor.isAdmin) {
      return deny(`cannot change ownership/lineage/visibility of project ${after.id}`);
    }
    if (
      before.status !== after.status &&
      !canAdvanceToStage(after.status, role, false)
    ) {
      return deny(`cannot advance project ${after.id} to ${after.status}`);
    }
  }
  for (const project of projectDiff.deleted) {
    if (
      !actor.isAdmin &&
      !canManageSharedSettings(actor) &&
      project.leadAuthorId !== actor.id
    ) {
      return deny(`cannot delete project ${project.id}`);
    }
  }

  // --- Weekly todos --------------------------------------------------------
  const todoDiff = diffById(current.weeklyTodos, next.weeklyTodos);
  const todoTargetRank = (memberId: string): number => {
    const target = memberById.get(memberId);
    return target ? ACCESS_ROLE_RANK[deriveAccessRole(target)] || 0 : -1;
  };
  const canAssignTodos =
    actor.isAdmin || role === 'SYS_ADMIN' || role === 'PROJECT_LEAD';
  const actorRank = ACCESS_ROLE_RANK[role] || 0;
  const canManageTodoFor = (todo: { memberId: string }): boolean => {
    if (actor.isAdmin) return true;
    if (todo.memberId === actor.id) return true;
    if (!canAssignTodos) return false;
    const targetRank = todoTargetRank(todo.memberId);
    return targetRank >= 0 && targetRank < actorRank;
  };
  const canReviewTodoTarget = (todo: { memberId: string }): boolean => {
    if (actor.isAdmin) return true;
    if (todo.memberId === actor.id) return true;
    const targetRank = todoTargetRank(todo.memberId);
    if (targetRank < 0) return false;
    if (targetRank >= ACCESS_ROLE_RANK.SYS_ADMIN) return false;
    if (role === 'PROJECT_LEAD' && targetRank >= actorRank) return false;
    return true;
  };
  const peerAcceptance = Boolean(
    current.allowPeerAcceptance || next.allowPeerAcceptance
  );
  const isTodoReviewer = (todo: { memberId: string; projectId?: string; taskId?: string }): boolean => {
    if (!canReviewTodoTarget(todo)) return false;
    if (canManageTodoFor(todo)) return true;
    const project = todo.projectId ? projectById.get(todo.projectId) : undefined;
    if (project && (project.leadAuthorId === actor.id || project.piId === actor.id)) {
      return true;
    }
    const task = todo.taskId ? next.tasks.find((item) => item.id === todo.taskId) : undefined;
    if (!task) return false;
    if (task.pi?.id === actor.id) return true;
    return canEditTask(task, actor.id, role, false, next.projects);
  };

  for (const todo of todoDiff.created) {
    if (todo.memberId !== actor.id && !canManageTodoFor(todo)) {
      return deny(`cannot create a todo for another member (${todo.id})`);
    }
    if (
      todo.acceptanceStatus &&
      todo.acceptanceStatus !== 'PENDING' &&
      todo.acceptanceStatus !== 'SUBMITTED'
    ) {
      return deny('new weekly todos must start as PENDING/SUBMITTED');
    }
    if (todo.acceptedById) {
      return deny('new weekly todos cannot carry an acceptance signer');
    }
    if (todo.assignedById && todo.assignedById !== actor.id) {
      return deny('cannot forge an assignment signer');
    }
  }
  for (const { before, after } of todoDiff.updated) {
    if (before.memberId !== after.memberId) {
      return deny(`cannot transfer todo ${after.id}`);
    }
    const isOwner = before.memberId === actor.id;
    const isReviewer = isTodoReviewer(before);
    // An accepted item is a signed record: nobody but an admin may edit it, and
    // the owner cannot quietly reopen it while the acceptance signer remains.
    if (before.acceptanceStatus === 'ACCEPTED') {
      if (after.acceptanceStatus === 'ACCEPTED') {
        return deny(`accepted weekly todo ${after.id} is read-only`);
      }
      if (isOwner || !isReviewer) {
        return deny(`only a reviewer may reopen accepted weekly todo ${after.id}`);
      }
      if (after.acceptedById && after.acceptedById !== actor.id) {
        return deny('reopening must record the reviewer who reopened it');
      }
    }
    if (!isOwner && !canReviewTodoTarget(before)) {
      return deny(`cannot review a higher-privilege member's todo ${after.id}`);
    }
    if (!isOwner && !isReviewer && !peerAcceptance) {
      return deny(`cannot change another member's todo ${after.id}`);
    }
    if (!isOwner && !canManageSharedSettings(actor) && !canManageTodoFor(before)) {
      // Peer/project reviewers may accept; task editors may also sync title.
      const linkedTask = before.taskId
        ? next.tasks.find((item) => item.id === before.taskId)
        : undefined;
      const isTaskEditor = Boolean(
        linkedTask && canEditTask(linkedTask, actor.id, role, false, next.projects)
      );
      const peerEditable = new Set([
        'acceptanceStatus',
        'acceptedById',
        'acceptedAt',
        'done',
        'notes',
      ]);
      if (isTaskEditor) peerEditable.add('title');
      const changedKeys = Object.keys({ ...before, ...after }).filter(
        (key) =>
          fingerprint((before as unknown as Record<string, unknown>)[key]) !==
          fingerprint((after as unknown as Record<string, unknown>)[key])
      );
      if (changedKeys.some((key) => !peerEditable.has(key))) {
        return deny('peer reviewers may only accept the todo');
      }
    }
    if (before.acceptanceStatus !== after.acceptanceStatus) {
      if (after.acceptanceStatus === 'ACCEPTED') {
        if (isOwner && !actor.isAdmin) {
          return deny('members cannot accept their own weekly todo');
        }
        if (!actor.isAdmin && !isReviewer && !peerAcceptance) {
          return deny('acceptance requires a reviewer or peer-acceptance mode');
        }
      } else if (!isOwner && !actor.isAdmin && !isReviewer) {
        return deny('cannot change another member acceptance status');
      }
    }
    if (
      before.assignedById !== after.assignedById &&
      after.assignedById &&
      after.assignedById !== actor.id
    ) {
      return deny('cannot forge an assignment signer');
    }
    // The signer is the reviewer behind the latest decision: it may only change
    // to the acting reviewer, never to someone else.
    if (
      before.acceptedById &&
      after.acceptedById !== before.acceptedById &&
      !actor.isAdmin &&
      !(isReviewer && !isOwner && (!after.acceptedById || after.acceptedById === actor.id))
    ) {
      return deny('acceptance signer is immutable');
    }
    if (!before.acceptedById && after.acceptedById && !actor.isAdmin) {
      if (
        after.acceptedById !== actor.id ||
        after.acceptanceStatus !== 'ACCEPTED'
      ) {
        return deny('cannot forge an acceptance signer');
      }
    }
  }
  for (const todo of todoDiff.deleted) {
    if (!canManageTodoFor(todo)) {
      return deny(`cannot delete another member's todo ${todo.id}`);
    }
  }

  // --- Direct requests -----------------------------------------------------
  const requestDiff = diffById(current.directRequests, next.directRequests);
  for (const request of requestDiff.created) {
    if (request.senderId !== actor.id) {
      return deny('cannot forge a request sender');
    }
    for (const reply of request.replies || []) {
      if (reply.authorId !== actor.id) {
        return deny('cannot forge a reply author');
      }
    }
  }
  for (const { before, after } of requestDiff.updated) {
    if (!canParticipateInRequest(before, actor)) {
      return deny(`cannot edit request ${after.id}`);
    }
    if (before.senderId !== after.senderId) {
      return deny('cannot transfer request ownership');
    }
    if (before.recipientId !== after.recipientId) {
      return deny('cannot change the recipient of an existing request');
    }

    const beforeReplies = Array.isArray(before.replies) ? before.replies : [];
    const afterReplies = Array.isArray(after.replies) ? after.replies : [];
    const beforeReplyMap = new Map(beforeReplies.map((reply) => [reply.id, reply]));
    const afterReplyIds = new Set(afterReplies.map((reply) => reply.id));
    for (const reply of beforeReplies) {
      if (!afterReplyIds.has(reply.id) && reply.authorId !== actor.id && !actor.isAdmin) {
        return deny('cannot delete another author reply');
      }
    }
    for (const reply of afterReplies) {
      const existing = beforeReplyMap.get(reply.id);
      if (existing) {
        if (
          existing.authorId !== reply.authorId ||
          existing.content !== reply.content ||
          existing.createdAt !== reply.createdAt
        ) {
          return deny('existing replies are immutable');
        }
      } else if (reply.authorId !== actor.id) {
        return deny('cannot forge a reply author');
      }
    }

    if (
      before.visibility === 'PRIVATE' &&
      after.visibility === 'PUBLIC' &&
      beforeReplies.some((reply) => reply.authorId !== actor.id) &&
      !actor.isAdmin
    ) {
      return deny('cannot publish a private thread containing other replies');
    }

    const isSender = before.senderId === actor.id;
    if (!isSender && before.senderId !== actor.id) {
      const immutable =
        before.title !== after.title ||
        before.content !== after.content ||
        before.visibility !== after.visibility;
      if (immutable) {
        return deny('recipients may only reply or change request status');
      }
    }
  }
  for (const request of requestDiff.deleted) {
    if (request.senderId !== actor.id) {
      return deny(`cannot delete request ${request.id}`);
    }
  }

  return { ok: true };
}

export function actorFromMember(
  member: LabMember,
  isAdmin: boolean
): WorkspaceActor {
  return {
    id: member.id,
    name: member.nameEn || member.nameZh || member.id,
    accessRole: deriveAccessRole(member),
    isAdmin,
  };
}
