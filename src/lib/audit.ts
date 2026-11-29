import crypto from 'crypto';
import type {
  AuditEntityType,
  AuditEvent,
  LabWorkspaceData,
} from '@/types';

export interface AuditActor {
  id: string;
  name: string;
  accessRole: string;
  isAdmin: boolean;
}

interface CollectionSpec {
  entityType: AuditEntityType;
  get: (data: LabWorkspaceData) => Array<{ id: string }> | undefined;
}

const COLLECTIONS: CollectionSpec[] = [
  { entityType: 'task', get: (d) => d.tasks },
  { entityType: 'project', get: (d) => d.projects },
  { entityType: 'member', get: (d) => d.members },
  { entityType: 'stage', get: (d) => d.stages },
  { entityType: 'venue', get: (d) => d.venues },
  { entityType: 'resource', get: (d) => d.resources },
  { entityType: 'resourceMovement', get: (d) => d.resourceMovements },
  { entityType: 'literatureItem', get: (d) => d.literatureItems },
  { entityType: 'weeklyTodo', get: (d) => d.weeklyTodos },
  { entityType: 'directRequest', get: (d) => d.directRequests },
  { entityType: 'checklistTemplate', get: (d) => d.checklistTemplates },
];

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

function fingerprint(entity: unknown): string {
  if (entity && typeof entity === 'object') {
    const clone = { ...(entity as Record<string, unknown>) };
    delete clone.pin;
    delete clone.hasPin;
    delete clone.sessionVersion;
    delete clone.createdAt;
    delete clone.updatedAt;
    return stableStringify(clone);
  }
  return stableStringify(entity);
}

function summarize(
  entityType: AuditEntityType,
  created: string[],
  updated: string[],
  deleted: string[]
): string {
  const parts: string[] = [];
  if (created.length) parts.push(`${created.length} created`);
  if (updated.length) parts.push(`${updated.length} updated`);
  if (deleted.length) parts.push(`${deleted.length} deleted`);
  return `${entityType}: ${parts.join(', ') || 'changed'}`;
}

/**
 * Builds one append-only audit event per affected collection. PIN values are
 * deliberately excluded from fingerprints and are never written to the log.
 */
export function buildWorkspaceAuditEvents(
  before: LabWorkspaceData,
  after: LabWorkspaceData,
  actor: AuditActor,
  revision: number
): AuditEvent[] {
  const events: AuditEvent[] = [];
  const at = new Date().toISOString();

  for (const spec of COLLECTIONS) {
    const beforeItems = spec.get(before) || [];
    const afterItems = spec.get(after) || [];
    const beforeMap = new Map(beforeItems.map((item) => [item.id, item]));
    const afterMap = new Map(afterItems.map((item) => [item.id, item]));
    const created: string[] = [];
    const updated: string[] = [];
    const deleted: string[] = [];

    afterMap.forEach((item, id) => {
      const previous = beforeMap.get(id);
      if (!previous) {
        created.push(id);
      } else if (fingerprint(previous) !== fingerprint(item)) {
        updated.push(id);
      }
    });
    beforeMap.forEach((_item, id) => {
      if (!afterMap.has(id)) deleted.push(id);
    });

    if (created.length || updated.length || deleted.length) {
      events.push({
        id: `audit-${crypto.randomUUID()}`,
        at,
        actorId: actor.id,
        actorName: actor.name,
        action: 'WORKSPACE_UPDATE',
        entityType: spec.entityType,
        entityIds: [...created, ...updated, ...deleted].slice(0, 1000),
        summary: summarize(spec.entityType, created, updated, deleted),
        revision,
      });
    }
  }

  const pinChangedIds = after.members
    .filter((member) => {
      const previous = before.members.find((item) => item.id === member.id);
      return previous && previous.pin !== member.pin;
    })
    .map((member) => member.id);
  if (pinChangedIds.length > 0) {
    events.push(
      makeAuditEvent(
        actor,
        'MEMBER_PIN_CHANGE',
        'member',
        pinChangedIds,
        'Member PIN hash changed',
        revision
      )
    );
  }

  const settingsChanged =
    JSON.stringify(before.notificationSettings) !== JSON.stringify(after.notificationSettings) ||
    JSON.stringify(before.outreachTracks) !== JSON.stringify(after.outreachTracks) ||
    Boolean(before.allowPeerAcceptance) !== Boolean(after.allowPeerAcceptance);
  if (settingsChanged) {
    events.push(
      makeAuditEvent(
        actor,
        'WORKSPACE_UPDATE',
        'workspace',
        [],
        'Shared workspace settings changed',
        revision
      )
    );
  }

  return events;
}

export function makeAuditEvent(
  actor: AuditActor,
  action: AuditEvent['action'],
  entityType: AuditEntityType,
  entityIds: string[],
  summary: string,
  revision: number
): AuditEvent {
  return {
    id: `audit-${crypto.randomUUID()}`,
    at: new Date().toISOString(),
    actorId: actor.id,
    actorName: actor.name,
    action,
    entityType,
    entityIds: entityIds.slice(0, 1000),
    summary,
    revision,
  };
}

export function appendCappedAuditLog(
  existing: AuditEvent[] | undefined,
  additions: AuditEvent[],
  cap = 5000
): AuditEvent[] {
  const merged = [...(existing || []), ...additions];
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}
