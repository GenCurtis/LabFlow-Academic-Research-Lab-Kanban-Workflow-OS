import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_STAGES,
  LAB_MEMBERS,
} from '@/data/mockData';
import {
  AccessRole,
  AuditEvent,
  BlockerCategory,
  ChecklistItem,
  LabMember,
  LabResource,
  LabWorkspaceData,
  MilestoneTemplate,
  Priority,
  ProjectItem,
  ProjectSnapshot,
  ResourceStatus,
  ResourceType,
  StageConfig,
  StorageMode,
  TaskItem,
  TaskLogicNode,
  VenuePreset,
  ViewMode,
  VisibilityLevel,
} from '@/types';
import {
  generateSessionSecret,
  hashPassword,
} from '@/lib/auth';
import {
  appendCappedAuditLog,
  AuditActor,
  buildWorkspaceAuditEvents,
} from '@/lib/audit';
import { getPrismaClient, isPostgresConfigured } from '@/lib/prisma';
import { generateInitialsAvatar } from '@/utils/avatar';
import { sanitizeWeeklyTodos } from '@/utils/weeklyTodos';
import { sanitizeResourceMovements } from '@/utils/resourceMovements';
import { sanitizeLiteratureItems } from '@/utils/literature';
import { sanitizeDirectRequests } from '@/utils/directRequests';
import {
  sanitizeProjectHandoffs,
  sanitizeProjectInheritanceLinks,
} from '@/utils/projectAnalytics';
import { normalizeWorkCategory } from '@/utils/workCategory';
import { isValidViewMode, sanitizePreferredViews } from '@/utils/viewPreferences';
import { sanitizeChecklistTemplates } from '@/utils/templates';
import {
  normalizeWorkshopTargetDate,
  normalizeWorkshopTranslationStatus,
  sanitizeOutreachTracks,
  sanitizeWorkshopPrograms,
} from '@/utils/outreachTracks';
import { sanitizeAssetLinks, sanitizeCustomAssetLinks } from '@/utils/assets';
import { normalizeExternalUrl } from '@/utils/venues';
import { sanitizeNotificationSettings } from '@/utils/notificationPayloads';
import {
  getDefaultWorkspaceData,
  pinServerTimestamps,
  sanitizeWorkspaceData,
  withoutMemberSecrets,
} from '@/lib/workspaceSanitize';

export interface PersistedWorkspaceRecord {
  data: LabWorkspaceData;
  adminPasswordHash: string;
  sessionSecret: string;
  revision: number;
  updatedAt: string;
  auditLog: AuditEvent[];
  projectSnapshots: ProjectSnapshot[];
  adminSessionVersion: number;
}

export interface PublicWorkspacePayload {
  data: LabWorkspaceData;
  revision: number;
  updatedAt: string;
  storageMode: StorageMode;
}

const DEFAULT_LAB_ID = 'lab-default';
const INSECURE_SESSION_SECRETS = new Set([
  'change-this-in-production-labflow-secret',
  'replace-with-random-64-char-hex-secret',
]);

function isInsecureSessionSecret(value: string | undefined): boolean {
  if (!value || INSECURE_SESSION_SECRETS.has(value)) return true;
  if (value.length < 64) return true;
  return new Set(value).size < 8;
}

function resolveInitialAdminPassword(): string {
  const configured = process.env.LABFLOW_DEFAULT_ADMIN_PASSWORD?.trim();
  if (
    process.env.NODE_ENV === 'production' &&
    (!configured ||
      configured.length < 8 ||
      configured === 'admin888' ||
      configured.startsWith('replace-with'))
  ) {
    const generated = crypto.randomBytes(12).toString('base64url');
    console.warn(
      `[LabFlow] A strong LABFLOW_DEFAULT_ADMIN_PASSWORD is required. Generated initial admin password: ${generated}`
    );
    return generated;
  }
  if (configured) return configured;
  return 'admin888';
}

function resolveSessionSecret(storedSecret: string): string {
  // A persisted secret is authoritative once the store exists, so an admin
  // password change can rotate it even when LABFLOW_SESSION_SECRET is set.
  if (!isInsecureSessionSecret(storedSecret)) return storedSecret;
  const configured = process.env.LABFLOW_SESSION_SECRET;
  if (!isInsecureSessionSecret(configured)) return configured as string;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'LABFLOW_SESSION_SECRET must be a 64-char random hex value in production'
    );
  }
  return storedSecret || generateSessionSecret();
}

// In-process async mutex to prevent concurrent file writes from racing
let writeChain: Promise<unknown> = Promise.resolve();
export function withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getLocalStoreFilePath(): string {
  const baseDir = process.env.LABFLOW_DATA_DIR || path.join(process.cwd(), '.data');
  return path.join(baseDir, 'labflow-state.json');
}

function createInitialRecord(): PersistedWorkspaceRecord {
  return {
    data: getDefaultWorkspaceData(),
    adminPasswordHash: hashPassword(resolveInitialAdminPassword()),
    sessionSecret: resolveSessionSecret(process.env.LABFLOW_SESSION_SECRET || ''),
    revision: 1,
    updatedAt: new Date().toISOString(),
    auditLog: [],
    projectSnapshots: [],
    adminSessionVersion: 0,
  };
}

export type StoreErrorCode =
  | 'READONLY_FILESYSTEM'
  | 'DATABASE_UNAVAILABLE'
  | 'STORE_WRITE_FAILED';

export function toPublicMember(member: LabMember): LabMember {
  const clean = { ...member };
  const hasPin = Boolean(clean.pin);
  delete clean.pin;
  delete clean.sessionVersion;
  return { ...clean, hasPin };
}

function publicWorkspaceData(
  data: LabWorkspaceData,
  includePins: boolean
): LabWorkspaceData {
  if (includePins) return data;
  return {
    ...data,
    members: data.members.map(toPublicMember),
    tasks: data.tasks.map((task) => ({
      ...task,
      leadAuthor: withoutMemberSecrets(task.leadAuthor) as LabMember,
      pi: withoutMemberSecrets(task.pi) as LabMember,
    })),
  };
}

function preserveMemberPins(
  current: LabMember[],
  next: LabMember[]
): LabMember[] {
  const currentById = new Map(current.map((member) => [member.id, member]));
  return next.map((member) => {
    const previous = currentById.get(member.id);
    if (!previous) {
      // Admin snapshots skip authz, so this is the only gate for new members:
      // they start without a PIN (activated via the reset endpoint) and with a
      // server-chosen session version.
      const fresh = { ...member };
      delete fresh.pin;
      delete fresh.sessionVersion;
      return fresh;
    }
    // PIN hashes are server-managed. Even a manager/admin snapshot must not
    // overwrite an existing hash; PIN changes go through the auth endpoint.
    const preserved = {
      ...member,
      sessionVersion: previous.sessionVersion,
    };
    if (previous.pin) {
      return { ...preserved, pin: previous.pin };
    }
    const clean = { ...preserved };
    delete clean.pin;
    return clean;
  });
}

export function classifyStoreError(err: unknown): StoreErrorCode {
  if (!err || typeof err !== 'object') {
    return 'STORE_WRITE_FAILED';
  }
  const e = err as { code?: string; name?: string; message?: string };
  if (e.code === 'EROFS' || e.code === 'EACCES' || e.code === 'EPERM') {
    return 'READONLY_FILESYSTEM';
  }
  if (
    e.code === 'P1000' ||
    e.code === 'P1001' ||
    e.code === 'P1002' ||
    e.code === 'P1003' ||
    e.name === 'PrismaClientInitializationError' ||
    (typeof e.message === 'string' &&
      (e.message.includes("Can't reach database server") ||
        e.message.includes('Prisma client unavailable')))
  ) {
    return 'DATABASE_UNAVAILABLE';
  }
  return 'STORE_WRITE_FAILED';
}

export function getStorageMode(): StorageMode {
  return isPostgresConfigured() ? 'postgres' : 'local-file';
}

// =========================================================================
// LOCAL FILE STORE ADAPTER
// =========================================================================

async function readLocalRecord(): Promise<PersistedWorkspaceRecord> {
  const filePath = getLocalStoreFilePath();
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspaceRecord>;
    if (!parsed.data || !parsed.adminPasswordHash || !parsed.sessionSecret) {
      throw new Error('Incomplete store file');
    }
    return {
      data: sanitizeWorkspaceData(parsed.data),
      adminPasswordHash: parsed.adminPasswordHash,
      sessionSecret: resolveSessionSecret(parsed.sessionSecret),
      revision: typeof parsed.revision === 'number' ? parsed.revision : 1,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
      auditLog: Array.isArray(parsed.auditLog) ? (parsed.auditLog as AuditEvent[]) : [],
      projectSnapshots: Array.isArray(parsed.projectSnapshots)
        ? (parsed.projectSnapshots as ProjectSnapshot[])
        : [],
      adminSessionVersion:
        typeof parsed.adminSessionVersion === 'number' ? parsed.adminSessionVersion : 0,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      // Never replace a corrupt/locked store with the demo seed. Quarantine it
      // for recovery and surface the failure to the caller.
      try {
        await fs.rename(filePath, `${filePath}.corrupt-${Date.now()}`);
        await fs.writeFile(`${filePath}.corrupt-marker`, new Date().toISOString(), 'utf8');
      } catch {}
      throw new Error('LOCAL_STORE_CORRUPT');
    }
    try {
      await fs.access(`${filePath}.corrupt-marker`);
      throw new Error('LOCAL_STORE_CORRUPT');
    } catch (markerError) {
      if ((markerError as Error).message === 'LOCAL_STORE_CORRUPT') throw markerError;
    }
    const initial = createInitialRecord();
    try {
      await writeLocalRecord(initial);
    } catch (writeErr) {
      // Allow booting on read-only hosts (e.g. serverless without DATABASE_URL);
      // explicit PUT saves will still surface the write error cleanly.
      console.warn('Could not initialize local workspace file:', writeErr);
    }
    return initial;
  }
}

async function writeLocalRecord(record: PersistedWorkspaceRecord): Promise<void> {
  const filePath = getLocalStoreFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(record, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

// =========================================================================
// POSTGRES / PRISMA ADAPTER
// =========================================================================

function mapDbRoleToMemberRole(role: string): LabMember['role'] {
  if (role === 'PHD_STUDENT') return 'PHD_CANDIDATE';
  if (role === 'COLLABORATOR') return 'VISITING_SCHOLAR';
  if (
    role === 'PI' ||
    role === 'POSTDOC' ||
    role === 'SENIOR_PHD' ||
    role === 'PHD_CANDIDATE' ||
    role === 'RA' ||
    role === 'VISITING_SCHOLAR'
  ) {
    return role;
  }
  return 'PHD_CANDIDATE';
}

function parseDateOrNull(value?: string): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function writePostgresRecord(record: PersistedWorkspaceRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error('Prisma client unavailable');

  const { data, adminPasswordHash, sessionSecret, revision, adminSessionVersion } = record;
  const fallbackPi =
    data.members.find((m) => m.role === 'PI' || m.accessRole === 'ADMIN_PI') || data.members[0];

  await prisma.$transaction(async (tx) => {
    await tx.workspaceConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        adminPasswordHash,
        sessionSecret,
        revision,
        adminSessionVersion,
        allowPeerAcceptance: Boolean(data.allowPeerAcceptance),
        outreachTracks: sanitizeOutreachTracks(
          data.outreachTracks
        ) as unknown as Prisma.InputJsonValue,
        weeklyTodos: (data.weeklyTodos || []) as unknown as Prisma.InputJsonValue,
        directRequests: sanitizeDirectRequests(
          data.directRequests
        ) as unknown as Prisma.InputJsonValue,
        checklistTemplates: sanitizeChecklistTemplates(
          data.checklistTemplates
        ) as unknown as Prisma.InputJsonValue,
        notificationSettings: sanitizeNotificationSettings(
          data.notificationSettings
        ) as unknown as Prisma.InputJsonValue,
        resourceMovements: sanitizeResourceMovements(
          data.resourceMovements
        ) as unknown as Prisma.InputJsonValue,
        literatureItems: sanitizeLiteratureItems(
          data.literatureItems
        ) as unknown as Prisma.InputJsonValue,
        projectSnapshots: (record.projectSnapshots || []) as unknown as Prisma.InputJsonValue,
        auditLog: (record.auditLog || []) as unknown as Prisma.InputJsonValue,
      },
      update: {
        adminPasswordHash,
        sessionSecret,
        revision,
        adminSessionVersion,
        allowPeerAcceptance: Boolean(data.allowPeerAcceptance),
        outreachTracks: sanitizeOutreachTracks(
          data.outreachTracks
        ) as unknown as Prisma.InputJsonValue,
        weeklyTodos: (data.weeklyTodos || []) as unknown as Prisma.InputJsonValue,
        directRequests: sanitizeDirectRequests(
          data.directRequests
        ) as unknown as Prisma.InputJsonValue,
        checklistTemplates: sanitizeChecklistTemplates(
          data.checklistTemplates
        ) as unknown as Prisma.InputJsonValue,
        notificationSettings: sanitizeNotificationSettings(
          data.notificationSettings
        ) as unknown as Prisma.InputJsonValue,
        resourceMovements: sanitizeResourceMovements(
          data.resourceMovements
        ) as unknown as Prisma.InputJsonValue,
        literatureItems: sanitizeLiteratureItems(
          data.literatureItems
        ) as unknown as Prisma.InputJsonValue,
        projectSnapshots: (record.projectSnapshots || []) as unknown as Prisma.InputJsonValue,
        auditLog: (record.auditLog || []) as unknown as Prisma.InputJsonValue,
      },
    });

    await tx.lab.upsert({
      where: { id: DEFAULT_LAB_ID },
      create: {
        id: DEFAULT_LAB_ID,
        name: 'LabFlow Research Lab',
        institution: 'Academic Institution',
        slug: 'labflow-default',
        piName: fallbackPi?.nameEn || 'Principal Investigator',
      },
      update: {
        piName: fallbackPi?.nameEn || 'Principal Investigator',
      },
    });

    // Clear and sync transactional workspace tables cleanly
    await tx.blocker.deleteMany();
    await tx.task.deleteMany();
    await tx.project.deleteMany();
    await tx.resourceSlot.deleteMany();
    await tx.stage.deleteMany();
    await tx.venuePreset.deleteMany();
    await tx.membership.deleteMany();
    await tx.user.deleteMany();

    if (data.stages.length > 0) {
      await tx.stage.createMany({
        data: data.stages.map((s, idx) => ({
          id: s.id,
          labelEn: s.labelEn,
          labelZh: s.labelZh,
          subTitleEn: s.subTitleEn || null,
          subTitleZh: s.subTitleZh || null,
          color: s.color,
          badgeBg: s.badgeBg,
          borderColor: s.borderColor,
          sortOrder: idx,
        })),
      });
    }

    if (data.venues.length > 0) {
      await tx.venuePreset.createMany({
        data: data.venues.map((v, idx) => ({
          id: v.id,
          name: v.name,
          tag: v.tag,
          url: normalizeExternalUrl(v.url) || null,
          defaultLeadId: v.defaultLeadId,
          milestones: v.milestones as unknown as Prisma.InputJsonValue,
          sortOrder: idx,
        })),
      });
    }

    const usedEmails = new Set<string>();
    const validUserIds = new Set<string>();
    if (data.members.length > 0) {
      await tx.user.createMany({
        data: data.members.map((m) => {
          let email = (m.email || `${m.id}@labflow.edu`).trim();
          if (usedEmails.has(email.toLowerCase())) {
            email = `${m.id}-${usedEmails.size}@labflow.edu`;
          }
          usedEmails.add(email.toLowerCase());
          validUserIds.add(m.id);
          return {
            id: m.id,
            email,
            name: m.nameEn || m.nameZh || m.id,
            nameZh: m.nameZh,
            nameEn: m.nameEn,
            titleZh: m.titleZh,
            titleEn: m.titleEn,
            avatar: m.avatar,
            role: m.role,
            accessRole: (['ADMIN_PI', 'SYS_ADMIN', 'PROJECT_LEAD', 'STUDENT_RA', 'AUDITOR_GUEST'].includes(
              String(m.accessRole)
            )
              ? m.accessRole
              : 'STUDENT_RA') as AccessRole,
            pin: m.pin || null,
            sessionVersion: m.sessionVersion || 0,
            preferredViews: m.preferredViews
              ? (sanitizePreferredViews(m.preferredViews) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            defaultView: m.defaultView && isValidViewMode(m.defaultView) ? m.defaultView : null,
          };
        }),
      });

      await tx.membership.createMany({
        data: data.members.map((m) => ({
          labId: DEFAULT_LAB_ID,
          userId: m.id,
          role: m.role,
        })),
      });
    }

    const fallbackUserId = data.members[0]?.id;
    const validProjectIds = new Set<string>();
    if (data.projects.length > 0 && fallbackUserId) {
      await tx.project.createMany({
        data: data.projects.map((p) => {
          validProjectIds.add(p.id);
          return {
            id: p.id,
            title: p.title,
            abstract: p.abstract || null,
            researchQuestion: p.researchQuestion || null,
            sharedDataset: p.sharedDataset || null,
            handoffHistory: p.handoffHistory
              ? (sanitizeProjectHandoffs(p.handoffHistory) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            inheritedFrom: p.inheritedFrom
              ? (sanitizeProjectInheritanceLinks(p.inheritedFrom, p.id) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            workshopPrograms: p.workshopPrograms
              ? (sanitizeWorkshopPrograms(p.workshopPrograms) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            workshopTranslationStatus:
              normalizeWorkshopTranslationStatus(p.workshopTranslationStatus) || null,
            workshopTargetDate: normalizeWorkshopTargetDate(p.workshopTargetDate) || null,
            workCategory: normalizeWorkCategory(p.workCategory),
            partnerOrg: p.partnerOrg || null,
            milestoneNode: p.milestoneNode || null,
            category: p.category || null,
            categoryColor: p.categoryColor || null,
            memberIds: (p.memberIds || []) as unknown as Prisma.InputJsonValue,
            targetVenue: p.targetVenue,
            targetVenueUrl: normalizeExternalUrl(p.targetVenueUrl) || null,
            tag: p.tag,
            submissionDeadline: parseDateOrNull(p.submissionDeadline),
            status: p.status,
            visibility: (p.visibility || 'PUBLIC') as VisibilityLevel,
            overleafUrl: p.assets?.overleaf || null,
            githubUrl: p.assets?.github || null,
            datasetUrl: p.assets?.dataset || null,
            zoteroUrl: p.assets?.zotero || null,
            customAssets:
              p.assets?.customLinks && sanitizeCustomAssetLinks(p.assets.customLinks).length > 0
                ? (sanitizeCustomAssetLinks(p.assets.customLinks) as unknown as Prisma.InputJsonValue)
                : Prisma.DbNull,
            labId: DEFAULT_LAB_ID,
            leadAuthorId: validUserIds.has(p.leadAuthorId) ? p.leadAuthorId : fallbackUserId,
            piId: validUserIds.has(p.piId) ? p.piId : fallbackUserId,
          };
        }),
      });
    }

    if (data.tasks.length > 0) {
      await tx.task.createMany({
        data: data.tasks.map((t) => ({
          id: t.id,
          title: t.title,
          description: t.description || null,
          workCategory: normalizeWorkCategory(t.workCategory),
          partnerOrg: t.partnerOrg || null,
          milestoneNode: t.milestoneNode || null,
          stage: t.stage,
          projectTag: t.projectTag,
          targetVenue: t.targetVenue,
          targetVenueUrl: normalizeExternalUrl(t.targetVenueUrl) || null,
          priority: t.priority as Priority,
          visibility: (t.visibility || 'PUBLIC') as VisibilityLevel,
          startDate: t.startDate || null,
          deadline: parseDateOrNull(t.deadline),
          progress: typeof t.progress === 'number' ? t.progress : 0,
          order: typeof t.order === 'number' ? t.order : 0,
          projectId: t.projectId && validProjectIds.has(t.projectId) ? t.projectId : null,
          assigneeId: t.leadAuthor?.id && validUserIds.has(t.leadAuthor.id) ? t.leadAuthor.id : null,
          piId: t.pi?.id && validUserIds.has(t.pi.id) ? t.pi.id : null,
          overleafUrl: t.assets?.overleaf || null,
          githubUrl: t.assets?.github || null,
          datasetUrl: t.assets?.dataset || null,
          zoteroUrl: t.assets?.zotero || null,
          customAssets:
            t.assets?.customLinks && sanitizeCustomAssetLinks(t.assets.customLinks).length > 0
              ? (sanitizeCustomAssetLinks(t.assets.customLinks) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
          tags: (t.tags || []) as unknown as Prisma.InputJsonValue,
          checklist: (t.checklist || []) as unknown as Prisma.InputJsonValue,
          logicTree: t.logicTree
            ? (t.logicTree as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
          isBlocked: Boolean(t.isBlocked),
          blockerCategory: t.blocker?.category ? (t.blocker.category as BlockerCategory) : null,
          blockerReason: t.blocker?.details || null,
          blockerTried: t.blocker?.tried || null,
          blockerEscalatedTo: t.blocker?.escalatedTo || null,
          blockerEscalatedToId:
            t.blocker?.escalatedToId && validUserIds.has(t.blocker.escalatedToId)
              ? t.blocker.escalatedToId
              : null,
          blockedAt: parseDateOrNull(t.blocker?.reportedAt),
          completedAt: parseDateOrNull(t.completedAt),
          createdAt: parseDateOrNull(t.createdAt) || new Date(),
          updatedAt: parseDateOrNull(t.updatedAt) || new Date(),
        })),
      });
    }

    if (data.resources.length > 0) {
      await tx.resourceSlot.createMany({
        data: data.resources.map((r) => ({
          id: r.id,
          labId: DEFAULT_LAB_ID,
          name: r.nameEn || r.nameZh,
          nameZh: r.nameZh,
          nameEn: r.nameEn,
          type: r.type as ResourceType,
          specs: r.specs,
          status: r.status as ResourceStatus,
          currentUser: r.currentUser || null,
          currentUserId: r.currentUserId || null,
          currentJob: r.currentJob || null,
          remainingHours: r.remainingHours || 0,
          vramUtilPercent: r.vramUtilPercent || 0,
          updatedAt: parseDateOrNull(r.updatedAt) || new Date(),
        })),
      });
    }
  });
}

async function readPostgresRecord(): Promise<PersistedWorkspaceRecord> {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error('Prisma client unavailable');

  const config = await prisma.workspaceConfig.findUnique({ where: { id: 'default' } });
  if (!config) {
    const initial = createInitialRecord();
    await writePostgresRecord(initial);
    return initial;
  }

  const [dbStages, dbVenues, dbUsers, dbProjects, dbTasks, dbResources] = await Promise.all([
    prisma.stage.findMany({ orderBy: { sortOrder: 'asc' } }),
    prisma.venuePreset.findMany({ orderBy: { sortOrder: 'asc' } }),
    prisma.user.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.project.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.task.findMany({ orderBy: { order: 'asc' } }),
    prisma.resourceSlot.findMany({ orderBy: { createdAt: 'asc' } }),
  ]);

  const members: LabMember[] = dbUsers.map((u) => ({
    id: u.id,
    nameZh: u.nameZh || u.name,
    nameEn: u.nameEn || u.name,
    role: mapDbRoleToMemberRole(u.role),
    accessRole: u.accessRole as AccessRole,
    titleZh: u.titleZh,
    titleEn: u.titleEn,
    avatar: u.avatar || generateInitialsAvatar(u.nameEn || u.name, u.id),
    email: u.email,
    pin: u.pin || undefined,
    sessionVersion: u.sessionVersion || 0,
    preferredViews: Array.isArray(u.preferredViews)
      ? sanitizePreferredViews(u.preferredViews)
      : undefined,
    defaultView:
      typeof u.defaultView === 'string' && isValidViewMode(u.defaultView)
        ? (u.defaultView as ViewMode)
        : undefined,
  }));

  const memberMap = new Map(members.map((m) => [m.id, m]));
  const fallbackMember: LabMember = members[0] || LAB_MEMBERS[0];
  const fallbackPi: LabMember =
    members.find((m) => m.role === 'PI' || m.accessRole === 'ADMIN_PI') || fallbackMember;

  const stages: StageConfig[] =
    dbStages.length > 0
      ? dbStages.map((s) => ({
          id: s.id,
          labelEn: s.labelEn,
          labelZh: s.labelZh,
          subTitleEn: s.subTitleEn || undefined,
          subTitleZh: s.subTitleZh || undefined,
          color: s.color,
          badgeBg: s.badgeBg,
          borderColor: s.borderColor,
        }))
      : DEFAULT_STAGES;

  const venues: VenuePreset[] = dbVenues.map((v) => ({
    id: v.id,
    name: v.name,
    tag: v.tag,
    url: normalizeExternalUrl((v as unknown as { url?: string | null }).url || undefined),
    defaultLeadId: v.defaultLeadId,
    milestones: (Array.isArray(v.milestones) ? v.milestones : []) as unknown as MilestoneTemplate[],
  }));

  const projects: ProjectItem[] = dbProjects.map((p) => {
    const cleanHandoffs = sanitizeProjectHandoffs(p.handoffHistory);
    const cleanInherited = sanitizeProjectInheritanceLinks(p.inheritedFrom, p.id);
    const cleanPrograms = sanitizeWorkshopPrograms(
      (p as unknown as { workshopPrograms?: unknown }).workshopPrograms
    );
    const customLinks = sanitizeCustomAssetLinks(
      (p as unknown as { customAssets?: unknown }).customAssets
    );
    return {
      id: p.id,
      title: p.title,
      abstract: p.abstract || undefined,
      researchQuestion: p.researchQuestion || undefined,
      sharedDataset: p.sharedDataset || undefined,
      handoffHistory: cleanHandoffs.length > 0 ? cleanHandoffs : undefined,
      inheritedFrom: cleanInherited.length > 0 ? cleanInherited : undefined,
      workshopPrograms: cleanPrograms.length > 0 ? cleanPrograms : undefined,
      workshopTranslationStatus: normalizeWorkshopTranslationStatus(
        (p as unknown as { workshopTranslationStatus?: unknown }).workshopTranslationStatus
      ),
      workshopTargetDate: normalizeWorkshopTargetDate(
        (p as unknown as { workshopTargetDate?: unknown }).workshopTargetDate
      ),
      workCategory: normalizeWorkCategory(p.workCategory),
      partnerOrg: p.partnerOrg || undefined,
      milestoneNode: p.milestoneNode || undefined,
      category: p.category || undefined,
      categoryColor: p.categoryColor || undefined,
      memberIds: Array.isArray(p.memberIds) ? (p.memberIds as string[]) : undefined,
      targetVenue: p.targetVenue,
      targetVenueUrl: normalizeExternalUrl(
        (p as unknown as { targetVenueUrl?: string | null }).targetVenueUrl || undefined
      ),
      tag: p.tag,
      submissionDeadline: p.submissionDeadline
        ? p.submissionDeadline.toISOString().split('T')[0]
        : undefined,
      status: p.status,
      leadAuthorId: p.leadAuthorId,
      piId: p.piId,
      visibility: p.visibility as VisibilityLevel,
      assets: sanitizeAssetLinks({
        overleaf: p.overleafUrl || undefined,
        github: p.githubUrl || undefined,
        dataset: p.datasetUrl || undefined,
        zotero: p.zoteroUrl || undefined,
        customLinks,
      }),
    };
  });

  const tasks: TaskItem[] = dbTasks.map((t) => {
    const customLinks = sanitizeCustomAssetLinks(
      (t as unknown as { customAssets?: unknown }).customAssets
    );
    return {
      id: t.id,
      title: t.title,
      description: t.description || undefined,
      workCategory: normalizeWorkCategory(t.workCategory),
      partnerOrg: t.partnerOrg || undefined,
      milestoneNode: t.milestoneNode || undefined,
      stage: t.stage,
      projectId: t.projectId || 'proj-general',
      projectTag: t.projectTag,
      targetVenue: t.targetVenue,
      targetVenueUrl: normalizeExternalUrl(
        (t as unknown as { targetVenueUrl?: string | null }).targetVenueUrl || undefined
      ),
      startDate: t.startDate || undefined,
      deadline: t.deadline ? t.deadline.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
      progress: t.progress,
      leadAuthor: (t.assigneeId && memberMap.get(t.assigneeId)) || fallbackMember,
      pi: (t.piId && memberMap.get(t.piId)) || fallbackPi,
      priority: t.priority as Priority,
      visibility: t.visibility as VisibilityLevel,
      assets: sanitizeAssetLinks({
        overleaf: t.overleafUrl || undefined,
        github: t.githubUrl || undefined,
        dataset: t.datasetUrl || undefined,
        zotero: t.zoteroUrl || undefined,
        customLinks,
      }),
      isBlocked: t.isBlocked,
      blocker:
        t.isBlocked && t.blockerCategory
          ? {
              category: t.blockerCategory as BlockerCategory,
              details: t.blockerReason || '',
              tried: t.blockerTried || '',
              escalatedTo: t.blockerEscalatedTo || fallbackPi.nameEn,
              escalatedToId: t.blockerEscalatedToId || undefined,
              reportedAt: (t.blockedAt || t.updatedAt).toISOString(),
            }
          : undefined,
      order: t.order,
      tags: Array.isArray(t.tags) ? (t.tags as string[]) : undefined,
      checklist: Array.isArray(t.checklist) ? (t.checklist as unknown as ChecklistItem[]) : undefined,
      logicTree:
        t.logicTree && typeof t.logicTree === 'object'
          ? (t.logicTree as unknown as TaskLogicNode)
          : undefined,
      completedAt: t.completedAt ? t.completedAt.toISOString() : undefined,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  });

  const resources: LabResource[] = dbResources.map((r) => ({
    id: r.id,
    nameZh: r.nameZh || r.name,
    nameEn: r.nameEn || r.name,
    type: r.type as ResourceType,
    specs: r.specs || '',
    status: r.status as ResourceStatus,
    currentUser: r.currentUser || undefined,
    currentUserId: r.currentUserId || undefined,
    currentJob: r.currentJob || undefined,
    remainingHours: r.remainingHours || undefined,
    vramUtilPercent: r.vramUtilPercent || undefined,
    updatedAt: r.updatedAt.toISOString(),
  }));

  return {
    data: {
      stages,
      tasks,
      projects,
      members,
      venues,
      resources,
      weeklyTodos: sanitizeWeeklyTodos(config.weeklyTodos),
      directRequests: sanitizeDirectRequests(config.directRequests),
      allowPeerAcceptance: Boolean(config.allowPeerAcceptance),
      outreachTracks: sanitizeOutreachTracks(
        (config as unknown as { outreachTracks?: unknown }).outreachTracks
      ),
      checklistTemplates: sanitizeChecklistTemplates(config.checklistTemplates),
      notificationSettings: sanitizeNotificationSettings(config.notificationSettings),
      resourceMovements: sanitizeResourceMovements(config.resourceMovements),
      literatureItems: sanitizeLiteratureItems(config.literatureItems),
    },
    adminPasswordHash: config.adminPasswordHash,
    sessionSecret: resolveSessionSecret(config.sessionSecret),
    revision: config.revision,
    updatedAt: config.updatedAt.toISOString(),
    auditLog: Array.isArray(config.auditLog) ? (config.auditLog as unknown as AuditEvent[]) : [],
    projectSnapshots: Array.isArray(config.projectSnapshots)
      ? (config.projectSnapshots as unknown as ProjectSnapshot[])
      : [],
    adminSessionVersion: config.adminSessionVersion || 0,
  };
}

// =========================================================================
// UNIFIED STORE OPERATIONS
// =========================================================================

export async function readRecord(): Promise<PersistedWorkspaceRecord> {
  if (isPostgresConfigured()) {
    return readPostgresRecord();
  }
  return readLocalRecord();
}

export async function writeRecord(record: PersistedWorkspaceRecord): Promise<void> {
  if (isPostgresConfigured()) {
    await writePostgresRecord(record);
    return;
  }
  await writeLocalRecord(record);
}

export async function getPublicWorkspaceState(): Promise<PublicWorkspacePayload> {
  return withStoreLock(async () => {
    const rec = await readRecord();
    return {
      data: publicWorkspaceData(rec.data, false),
      revision: rec.revision,
      updatedAt: rec.updatedAt,
      storageMode: getStorageMode(),
    };
  });
}

export async function saveWorkspaceData(
  nextData: Partial<LabWorkspaceData>,
  expectedRevision?: number,
  actor?: AuditActor
): Promise<PublicWorkspacePayload & { conflict: boolean }> {
  return withStoreLock(async () => {
    const current = await readRecord();
    if (
      typeof expectedRevision === 'number' &&
      expectedRevision > 0 &&
      current.revision !== expectedRevision
    ) {
      return {
        data: publicWorkspaceData(current.data, false),
        revision: current.revision,
        updatedAt: current.updatedAt,
        storageMode: getStorageMode(),
        conflict: true,
      };
    }

    const sanitized = pinServerTimestamps(current.data, sanitizeWorkspaceData(nextData));
    const nextWorkspace: LabWorkspaceData = {
      ...sanitized,
      // A public GET strips PINs; a subsequent whole-workspace PUT must not
      // silently delete the stored hashes.
      members: preserveMemberPins(current.data.members, sanitized.members),
    };
    const nextRevision = current.revision + 1;
    const auditEvents = actor
      ? buildWorkspaceAuditEvents(current.data, nextWorkspace, actor, nextRevision)
      : [];
    const updatedRecord: PersistedWorkspaceRecord = {
      ...current,
      data: nextWorkspace,
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
      auditLog: appendCappedAuditLog(current.auditLog, auditEvents),
    };
    await writeRecord(updatedRecord);
    return {
      data: publicWorkspaceData(updatedRecord.data, false),
      revision: updatedRecord.revision,
      updatedAt: updatedRecord.updatedAt,
      storageMode: getStorageMode(),
      conflict: false,
    };
  });
}
