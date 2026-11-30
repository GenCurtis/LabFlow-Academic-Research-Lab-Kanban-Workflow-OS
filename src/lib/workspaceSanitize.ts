import crypto from 'crypto';
import {
  createInitialDirectRequests,
  createInitialWeeklyTodos,
  DEFAULT_STAGES,
  DEFAULT_VENUES,
  INITIAL_PROJECTS,
  INITIAL_RESOURCES,
  INITIAL_TASKS,
  LAB_MEMBERS,
} from '@/data/mockData';
import type { LabMember, LabWorkspaceData } from '@/types';
import { sanitizeAssetLinks } from '@/utils/assets';
import { sanitizeDirectRequests } from '@/utils/directRequests';
import {
  sanitizeProjects,
} from '@/utils/projectAnalytics';
import { deriveAccessRole } from '@/utils/rbac';
import { sanitizeResourceMovements } from '@/utils/resourceMovements';
import { sanitizeLiteratureItems } from '@/utils/literature';
import {
  DEFAULT_CHECKLIST_TEMPLATES,
  sanitizeChecklistTemplates,
} from '@/utils/templates';
import { sanitizeWeeklyTodos } from '@/utils/weeklyTodos';
import { normalizeExternalUrl } from '@/utils/venues';
import {
  DEFAULT_OUTREACH_TRACKS,
  sanitizeOutreachTracks,
} from '@/utils/outreachTracks';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  sanitizeNotificationSettings,
} from '@/utils/notificationPayloads';

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  // Keep the last copy: merge appends authoritative server copies after the
  // client snapshot, so a normalized/colliding id must not let the client win.
  const byId = new Map<string, T>();
  for (const item of items) {
    if (item?.id) byId.set(item.id, item);
  }
  return Array.from(byId.values());
}

function invalidIdReason(id: unknown): string | null {
  if (typeof id !== 'string' || !id) return 'missing-id';
  if (id !== id.trim()) return 'whitespace-id';
  if (id.length > 200) return 'long-id';
  return null;
}

export function findDuplicateIds(data: Partial<LabWorkspaceData>): string[] {
  const duplicates: string[] = [];
  const collections: Array<[string, Array<{ id?: string }> | undefined]> = [
    ['stages', data.stages],
    ['tasks', data.tasks],
    ['projects', data.projects],
    ['members', data.members],
    ['venues', data.venues],
    ['resources', data.resources],
    ['resourceMovements', data.resourceMovements],
    ['literatureItems', data.literatureItems],
    ['weeklyTodos', data.weeklyTodos],
    ['directRequests', data.directRequests],
    ['checklistTemplates', data.checklistTemplates],
  ];
  const checkItems = (items: Array<{ id?: string }>, name: string) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (!item) {
        duplicates.push(`${name}:<missing-id>`);
        continue;
      }
      const invalid = invalidIdReason(item.id);
      if (invalid) {
        duplicates.push(`${name}:<${invalid}>`);
        continue;
      }
      const id = item.id as string;
      if (seen.has(id)) duplicates.push(`${name}:${id}`);
      seen.add(id);
    }
  };
  for (const [name, items] of collections) {
    if (Array.isArray(items)) checkItems(items, name);
  }

  const checkNested = (
    items: Array<{ id?: string }> | undefined,
    name: string
  ) => {
    if (items === undefined) return;
    if (!Array.isArray(items)) {
      duplicates.push(`${name}:<invalid-list>`);
      return;
    }
    checkItems(items, name);
  };
  const checkLogicLevel = (
    nodes: Array<{ id?: string; children?: unknown }>,
    path: string,
    depth = 0
  ) => {
    if (!Array.isArray(nodes)) {
      duplicates.push(`${path}:<invalid-children>`);
      return;
    }
    if (depth > 40) {
      duplicates.push(`${path}:<depth-limit>`);
      return;
    }
    checkNested(nodes as Array<{ id?: string }>, path);
    for (const node of nodes) {
      const children = node.children;
      if (children !== undefined && !Array.isArray(children)) {
        duplicates.push(`${path}/${node.id || '<missing>'}/children:<invalid-children>`);
        continue;
      }
      checkLogicLevel(
        (children || []) as Array<{ id?: string; children?: unknown }>,
        `${path}/${node.id || '<missing>'}/children`,
        depth + 1
      );
    }
  };
  for (const task of data.tasks || []) {
    checkNested(task.checklist, `tasks:${task.id}:checklist`);
    if (task.logicTree) {
      checkLogicLevel([task.logicTree], `tasks:${task.id}:logicTree`);
    }
    checkNested(task.assets?.customLinks, `tasks:${task.id}:assets.customLinks`);
  }
  for (const request of data.directRequests || []) {
    checkNested(request.replies, `directRequests:${request.id}:replies`);
  }
  for (const project of data.projects || []) {
    checkNested(project.handoffHistory, `projects:${project.id}:handoffHistory`);
    checkNested(project.inheritedFrom, `projects:${project.id}:inheritedFrom`);
    checkNested(project.assets?.customLinks, `projects:${project.id}:assets.customLinks`);
  }
  return duplicates;
}

export function getDefaultWorkspaceData(): LabWorkspaceData {
  return structuredClone({
    stages: DEFAULT_STAGES,
    tasks: INITIAL_TASKS,
    projects: INITIAL_PROJECTS,
    members: LAB_MEMBERS,
    venues: DEFAULT_VENUES,
    resources: INITIAL_RESOURCES,
    resourceMovements: [],
    literatureItems: [],
    weeklyTodos: createInitialWeeklyTodos(),
    directRequests: createInitialDirectRequests(),
    allowPeerAcceptance: false,
    outreachTracks: [...DEFAULT_OUTREACH_TRACKS],
    checklistTemplates: DEFAULT_CHECKLIST_TEMPLATES,
    notificationSettings: structuredClone(DEFAULT_NOTIFICATION_SETTINGS),
  });
}

export function withoutMemberSecrets(member?: LabMember): LabMember | undefined {
  if (!member) return undefined;
  const clean = { ...member };
  delete clean.pin;
  delete clean.hasPin;
  clean.email = '';
  delete clean.sessionVersion;
  return clean;
}

export function sanitizeWorkspaceData(input: Partial<LabWorkspaceData>): LabWorkspaceData {
  const defaults = getDefaultWorkspaceData();
  const fallbackMember = defaults.members[0];
  return {
    stages: dedupeById(
      Array.isArray(input.stages) && input.stages.length > 0 ? input.stages : defaults.stages
    ),
    tasks: dedupeById(
      Array.isArray(input.tasks)
        ? input.tasks.map((task) => {
          const leadAuthor =
            (withoutMemberSecrets(task.leadAuthor) || task.leadAuthor || fallbackMember) as LabMember;
          const pi = (withoutMemberSecrets(task.pi) || task.pi || fallbackMember) as LabMember;
          return {
            ...task,
            title: task.title || 'Untitled task',
            stage: task.stage || 'IDEATION',
            priority: task.priority || 'MEDIUM',
            projectTag: task.projectTag || '',
            targetVenue: task.targetVenue || '',
            deadline: task.deadline || '',
            leadAuthor,
            pi,
            assets: sanitizeAssetLinks(task.assets),
            targetVenueUrl: normalizeExternalUrl(task.targetVenueUrl),
            progress:
              typeof task.progress === 'number'
                ? Math.max(0, Math.min(100, task.progress))
                : 0,
            order: typeof task.order === 'number' ? task.order : 0,
            createdAt: task.createdAt || new Date().toISOString(),
            updatedAt: task.updatedAt || new Date().toISOString(),
          };
        })
      : []
    ),
    projects: dedupeById(
      Array.isArray(input.projects)
        ? sanitizeProjects(input.projects).map((project) => ({
            ...project,
            title: project.title || 'Untitled project',
            targetVenue: project.targetVenue || '',
            tag: project.tag || '',
            status: project.status || 'IDEATION',
            leadAuthorId: project.leadAuthorId || fallbackMember.id,
            piId: project.piId || fallbackMember.id,
          }))
        : []
    ),
    members: dedupeById(
      Array.isArray(input.members)
        ? input.members.map((member) => {
            const clean = { ...member };
            delete clean.hasPin;
            if (!clean.id) clean.id = `member-${crypto.randomUUID()}`;
            clean.nameZh = clean.nameZh || clean.nameEn || clean.id;
            clean.nameEn = clean.nameEn || clean.nameZh;
            clean.email = clean.email || `${clean.id}@labflow.edu`;
            clean.role = clean.role || 'PHD_CANDIDATE';
            clean.accessRole = clean.accessRole || deriveAccessRole(clean);
            return clean;
          })
        : defaults.members
    ),
    venues: dedupeById(
      Array.isArray(input.venues)
        ? input.venues.map((v) => ({
            ...v,
            url: normalizeExternalUrl(v.url),
          }))
        : defaults.venues
    ),
    resources: dedupeById(Array.isArray(input.resources) ? input.resources : []),
    resourceMovements: dedupeById(sanitizeResourceMovements(input.resourceMovements)),
    literatureItems: dedupeById(sanitizeLiteratureItems(input.literatureItems)),
    weeklyTodos: dedupeById(sanitizeWeeklyTodos(input.weeklyTodos)),
    directRequests: dedupeById(sanitizeDirectRequests(input.directRequests)),
    allowPeerAcceptance: Boolean(input.allowPeerAcceptance),
    outreachTracks: sanitizeOutreachTracks(input.outreachTracks),
    checklistTemplates: dedupeById(sanitizeChecklistTemplates(input.checklistTemplates)),
    notificationSettings: sanitizeNotificationSettings(input.notificationSettings),
  };
}

const TIMESTAMPED_COLLECTIONS = [
  'stages',
  'tasks',
  'projects',
  'members',
  'venues',
  'resources',
  'resourceMovements',
  'literatureItems',
  'weeklyTodos',
  'directRequests',
  'checklistTemplates',
] as const;

const CLOCK_SKEW_MS = 5 * 60_000;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function contentFingerprint(entity: Record<string, unknown>): string {
  const clone: Record<string, unknown> = { ...entity };
  delete clone.createdAt;
  delete clone.updatedAt;
  delete clone.pin;
  delete clone.hasPin;
  delete clone.sessionVersion;
  return stableStringify(clone);
}

/**
 * Timestamps are server-managed for entities that already exist. Authorization
 * ignores them when deciding what changed, so without this a member could
 * backdate or "touch" another member's records unaudited: `createdAt` is
 * always kept, and `updatedAt` only moves when the content actually changed
 * (and never into the future).
 */
export function pinServerTimestamps(
  current: LabWorkspaceData,
  next: LabWorkspaceData,
  now = Date.now()
): LabWorkspaceData {
  const result = { ...next } as unknown as Record<string, unknown>;
  for (const key of TIMESTAMPED_COLLECTIONS) {
    const before = (current as unknown as Record<string, unknown>)[key];
    const after = result[key];
    if (!Array.isArray(before) || !Array.isArray(after)) continue;
    const previousById = new Map(
      (before as Array<Record<string, unknown>>).map((item) => [item.id, item])
    );
    result[key] = (after as Array<Record<string, unknown>>).map((item) => {
      const previous = previousById.get(item.id);
      if (!previous) return item;
      const pinned: Record<string, unknown> = { ...item };
      if ('createdAt' in previous) pinned.createdAt = previous.createdAt;
      if ('updatedAt' in previous || 'updatedAt' in item) {
        const changed = contentFingerprint(previous) !== contentFingerprint(item);
        const claimed = Date.parse(String(item.updatedAt));
        if (!changed) pinned.updatedAt = previous.updatedAt;
        else if (!Number.isFinite(claimed) || claimed > now + CLOCK_SKEW_MS) {
          pinned.updatedAt = new Date(now).toISOString();
        }
      }
      return pinned;
    });
  }
  return result as unknown as LabWorkspaceData;
}
