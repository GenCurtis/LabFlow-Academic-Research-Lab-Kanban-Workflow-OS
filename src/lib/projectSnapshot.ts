import crypto from 'crypto';
import type {
  LabMember,
  ProjectItem,
  ProjectSnapshot,
  ProjectSnapshotPayload,
  TaskItem,
} from '@/types';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

function snapshotMember(member: LabMember): LabMember {
  return {
    id: member.id,
    nameEn: member.nameEn,
    nameZh: member.nameZh,
    role: member.role,
    accessRole: member.accessRole,
    titleEn: member.titleEn,
    titleZh: member.titleZh,
    avatar: member.avatar,
    email: '',
  };
}

export function buildProjectSnapshotPayload(
  project: ProjectItem,
  tasks: TaskItem[],
  members: LabMember[]
): ProjectSnapshotPayload {
  const memberMap = new Map(members.map((member) => [member.id, snapshotMember(member)]));
  const fallback = members[0] ? snapshotMember(members[0]) : undefined;
  const safeTasks = tasks.map((task) => ({
    ...task,
    leadAuthor: memberMap.get(task.leadAuthor?.id) || fallback || snapshotMember(task.leadAuthor),
    pi: memberMap.get(task.pi?.id) || fallback || snapshotMember(task.pi),
  }));
  const referencedIds = new Set<string>([
    project.leadAuthorId,
    project.piId,
    ...(project.memberIds || []),
    ...safeTasks.flatMap((task) => [task.leadAuthor?.id, task.pi?.id]).filter(Boolean),
  ]);
  return {
    project: {
      ...project,
      memberIds: [...(project.memberIds || [])],
    },
    tasks: safeTasks,
    members: Array.from(referencedIds)
      .map((id) => memberMap.get(id))
      .filter((member): member is LabMember => Boolean(member)),
  };
}

export function hashProjectSnapshot(payload: ProjectSnapshotPayload): string {
  // Normalize via JSON first: the stored snapshot omits undefined optional
  // fields, so hashing the in-memory object directly would not verify after
  // a read-back.
  const canonical = JSON.parse(JSON.stringify(payload)) as ProjectSnapshotPayload;
  return crypto.createHash('sha256').update(stableStringify(canonical)).digest('hex');
}

export function verifyProjectSnapshot(snapshot: ProjectSnapshot): boolean {
  return hashProjectSnapshot(snapshot.payload) === snapshot.hash;
}
