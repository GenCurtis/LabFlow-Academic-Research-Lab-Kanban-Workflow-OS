import type {
  LabResource,
  ResourceMovement,
  ResourceMovementType,
} from '@/types';

const VALID_TYPES = new Set<ResourceMovementType>(['CLAIM', 'RELEASE', 'ADJUST']);
const MAX_TEXT = 500;
const MAX_MOVEMENTS = 5000;

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

export function sanitizeResourceMovements(raw: unknown): ResourceMovement[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, index): ResourceMovement | null => {
      const resourceId = cleanText(item.resourceId);
      const actorId = cleanText(item.actorId);
      const actorName = cleanText(item.actorName);
      const type = String(item.type || '') as ResourceMovementType;
      if (!resourceId || !actorId || !actorName || !VALID_TYPES.has(type)) return null;
      const at =
        typeof item.at === 'string' && !Number.isNaN(Date.parse(item.at))
          ? new Date(item.at).toISOString()
          : new Date().toISOString();
      const hoursDelta =
        typeof item.hoursDelta === 'number' && Number.isFinite(item.hoursDelta)
          ? Math.max(-10000, Math.min(10000, item.hoursDelta))
          : undefined;
      return {
        id:
          typeof item.id === 'string' && item.id
            ? item.id
            : `movement-${Date.now()}-${index}`,
        resourceId,
        type,
        actorId,
        actorName,
        job: cleanText(item.job) || undefined,
        hoursDelta,
        note: cleanText(item.note) || undefined,
        at,
      };
    })
    .filter((item): item is ResourceMovement => item !== null)
    .slice(-MAX_MOVEMENTS);
}

export function appendResourceMovement(
  movements: ResourceMovement[] | undefined,
  movement: Omit<ResourceMovement, 'id' | 'at'> & { at?: string }
): ResourceMovement[] {
  const next: ResourceMovement = {
    ...movement,
    id: `movement-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: movement.at || new Date().toISOString(),
  };
  return [...(movements || []), next].slice(-MAX_MOVEMENTS);
}

export function movementsForResource(
  movements: ResourceMovement[] | undefined,
  resourceId: string,
  limit = 20
): ResourceMovement[] {
  return (movements || [])
    .filter((movement) => movement.resourceId === resourceId)
    .slice(-Math.max(1, limit))
    .reverse();
}

export function movementLabel(
  movement: ResourceMovement,
  resource: LabResource | undefined,
  language: 'zh' | 'en'
): string {
  const resourceName = resource
    ? language === 'zh'
      ? resource.nameZh
      : resource.nameEn
    : movement.resourceId;
  const action =
    movement.type === 'CLAIM'
      ? language === 'zh'
        ? '占用'
        : 'claimed'
      : movement.type === 'RELEASE'
      ? language === 'zh'
        ? '释放'
        : 'released'
      : language === 'zh'
      ? '调整'
      : 'adjusted';
  return `${movement.actorName} ${action} ${resourceName}`;
}
