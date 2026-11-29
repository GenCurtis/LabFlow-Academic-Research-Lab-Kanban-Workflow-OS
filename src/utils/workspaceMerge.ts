import type { LabWorkspaceData } from '@/types';

export interface WorkspaceMergeResult {
  data: LabWorkspaceData;
  conflicts: string[];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function equal(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasId(value: unknown): value is { id: string } {
  return isRecord(value) && typeof value.id === 'string';
}

function mergeById(
  base: Array<{ id: string }> | undefined,
  local: Array<{ id: string }>,
  server: Array<{ id: string }>,
  path: string,
  conflicts: string[]
): Array<{ id: string }> {
  const baseMap = new Map((base || []).map((item) => [item.id, item]));
  const localMap = new Map(local.map((item) => [item.id, item]));
  const serverMap = new Map(server.map((item) => [item.id, item]));
  const ids = new Set<string>();
  baseMap.forEach((_item, id) => ids.add(id));
  localMap.forEach((_item, id) => ids.add(id));
  serverMap.forEach((_item, id) => ids.add(id));

  const merged: Array<{ id: string }> = [];
  ids.forEach((id) => {
    const baseItem = baseMap.get(id);
    const localItem = localMap.get(id);
    const serverItem = serverMap.get(id);

    if (!localItem && !serverItem) return;

    if (!baseItem && !serverItem) {
      if (localItem) merged.push(localItem); // locally created
      return;
    }
    if (!baseItem && !localItem) {
      if (serverItem) merged.push(serverItem); // created on the server
      return;
    }

    if (!localItem) {
      if (equal(serverItem, baseItem)) {
        return; // deleted locally
      }
      conflicts.push(`${path}[${id}] deleted locally but changed on server; kept server`);
      if (serverItem) merged.push(serverItem);
      return;
    }

    if (!serverItem) {
      if (equal(localItem, baseItem)) {
        return; // deleted on server
      }
      conflicts.push(`${path}[${id}] deleted on server but changed locally; kept local`);
      merged.push(localItem);
      return;
    }

    const item = mergeValue(baseItem, localItem, serverItem, `${path}[${id}]`, conflicts);
    if (hasId(item)) merged.push(item);
  });

  // Keep local ordering, then append server-only additions deterministically.
  const localOrder = local.map((item) => item.id);
  const order = new Map(localOrder.map((id, index) => [id, index]));
  merged.sort((a, b) => {
    const ai = order.get(a.id);
    const bi = order.get(b.id);
    if (ai === undefined && bi === undefined) return a.id.localeCompare(b.id);
    if (ai === undefined) return 1;
    if (bi === undefined) return -1;
    return ai - bi;
  });
  return merged;
}

function mergeValue(
  base: unknown,
  local: unknown,
  server: unknown,
  path: string,
  conflicts: string[]
): unknown {
  if (equal(local, server)) return local;
  if (equal(local, base)) return server;
  if (equal(server, base)) return local;

  if (Array.isArray(local) && Array.isArray(server)) {
    const localHasIds = local.every(hasId);
    const serverHasIds = server.every(hasId);
    const baseHasIds = !base || (Array.isArray(base) && base.every(hasId));
    if (localHasIds && serverHasIds && baseHasIds) {
      return mergeById(
        (base as Array<{ id: string }> | undefined) || [],
        local as Array<{ id: string }>,
        server as Array<{ id: string }>,
        path,
        conflicts
      );
    }
    conflicts.push(`${path} changed on both sides; kept local`);
    return local;
  }

  if (isRecord(local) && isRecord(server) && (base === undefined || isRecord(base))) {
    const baseRecord = isRecord(base) ? base : {};
    const result: Record<string, unknown> = {};
    const keys = new Set<string>();
    Object.keys(baseRecord).forEach((key) => keys.add(key));
    Object.keys(local).forEach((key) => keys.add(key));
    Object.keys(server).forEach((key) => keys.add(key));
    keys.forEach((key) => {
      result[key] = mergeValue(
        baseRecord[key],
        local[key],
        server[key],
        `${path}.${key}`,
        conflicts
      );
    });
    return result;
  }

  conflicts.push(`${path} changed on both sides; kept local`);
  return local;
}

/**
 * Three-way merge used when the server returns 409. It preserves independent
 * edits from both sides and falls back to local values on true conflicts,
 * while surfacing the conflicting paths to the caller.
 */
export function mergeWorkspaceData(
  base: LabWorkspaceData | null | undefined,
  local: LabWorkspaceData,
  server: LabWorkspaceData
): WorkspaceMergeResult {
  const conflicts: string[] = [];
  if (!base) {
    conflicts.push('No base snapshot; local workspace kept');
    return { data: local, conflicts };
  }

  const data = mergeValue(base, local, server, 'workspace', conflicts) as LabWorkspaceData;
  return { data, conflicts };
}
