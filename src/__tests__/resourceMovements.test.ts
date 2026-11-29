import { describe, expect, it } from 'vitest';
import { getDefaultWorkspaceData } from '@/lib/store';
import { authorizeWorkspaceMutation } from '@/lib/authz';
import {
  appendResourceMovement,
  movementsForResource,
  sanitizeResourceMovements,
} from '@/utils/resourceMovements';
import type { LabWorkspaceData, ResourceMovement } from '@/types';

describe('resource movement ledger', () => {
  it('sanitizes malformed entries and keeps valid movements', () => {
    const valid: ResourceMovement = {
      id: 'movement-1',
      resourceId: 'res-gpu-1',
      type: 'CLAIM',
      actorId: 'member-student1',
      actorName: 'Student 1',
      hoursDelta: 8,
      at: '2026-11-29T10:00:00.000Z',
    };
    const sanitized = sanitizeResourceMovements([
      valid,
      { ...valid, id: 'bad-type', type: 'DELETE' },
      { ...valid, id: 'no-actor', actorId: '' },
      { ...valid, id: 'bad-date', at: 'not-a-date' },
      null,
    ]);
    expect(sanitized).toHaveLength(2);
    expect(sanitized[0].id).toBe('movement-1');
    expect(sanitized[1].id).toBe('bad-date');
    expect(Number.isNaN(Date.parse(sanitized[1].at))).toBe(false);
  });

  it('appends and filters movements per resource', () => {
    const first = appendResourceMovement([], {
      resourceId: 'res-a',
      type: 'CLAIM',
      actorId: 'member-student1',
      actorName: 'Student 1',
    });
    const second = appendResourceMovement(first, {
      resourceId: 'res-b',
      type: 'RELEASE',
      actorId: 'member-student1',
      actorName: 'Student 1',
    });
    expect(second).toHaveLength(2);
    expect(movementsForResource(second, 'res-a')).toHaveLength(1);
    expect(movementsForResource(second, 'res-a')[0].type).toBe('CLAIM');
  });

  it('allows a complete self claim/release but blocks forged actors, manager-only types and edits', () => {
    const base = getDefaultWorkspaceData();
    const idle = base.resources.find((resource) => resource.status === 'IDLE')!;
    const student = base.members.find((member) => member.id === 'member-student3')!;
    const studentName = student.nameEn || student.nameZh;
    const actor = {
      id: student.id,
      name: studentName,
      accessRole: 'STUDENT_RA' as const,
      isAdmin: false,
    };
    const sysAdmin = {
      id: 'member-sys',
      name: 'Sys Admin',
      accessRole: 'SYS_ADMIN' as const,
      isAdmin: false,
    };
    const claim: ResourceMovement = {
      id: 'movement-claim',
      resourceId: idle.id,
      type: 'CLAIM',
      actorId: student.id,
      actorName: studentName,
      hoursDelta: 2,
      at: new Date().toISOString(),
    };
    const withClaimedResource = (data = base) => {
      const next = structuredClone(data);
      const resource = next.resources.find((item) => item.id === idle.id)!;
      resource.status = 'OCCUPIED';
      resource.currentUser = studentName;
      resource.currentUserId = student.id;
      resource.currentJob = 'Test claim';
      resource.remainingHours = 2;
      resource.vramUtilPercent = 50;
      resource.updatedAt = new Date().toISOString();
      return next;
    };

    const selfClaim = withClaimedResource();
    selfClaim.resourceMovements = [claim];
    expect(authorizeWorkspaceMutation(base, selfClaim, actor).ok).toBe(true);

    const silentClaim = withClaimedResource();
    silentClaim.resourceMovements = [];
    expect(authorizeWorkspaceMutation(base, silentClaim, actor).ok).toBe(false);

    const forgedActor = withClaimedResource();
    forgedActor.resourceMovements = [{ ...claim, actorId: 'member-student1' }];
    expect(authorizeWorkspaceMutation(base, forgedActor, actor).ok).toBe(false);

    const adjust = structuredClone(base);
    adjust.resourceMovements = [{ ...claim, type: 'ADJUST' }];
    expect(authorizeWorkspaceMutation(base, adjust, actor).ok).toBe(false);
    expect(authorizeWorkspaceMutation(base, adjust, sysAdmin).ok).toBe(true);

    const appendOnlyBase = withClaimedResource();
    appendOnlyBase.resourceMovements = [claim];
    const edited = structuredClone(appendOnlyBase);
    edited.resourceMovements![0].note = 'tampered';
    expect(authorizeWorkspaceMutation(appendOnlyBase, edited, actor).ok).toBe(false);

    const deleted = structuredClone(appendOnlyBase);
    deleted.resourceMovements = [];
    expect(authorizeWorkspaceMutation(appendOnlyBase, deleted, actor).ok).toBe(false);
  });

  it('rejects claims on another member\'s resource, stale timestamps, inflated hours and rename spoofing', () => {
    const base = getDefaultWorkspaceData();
    const held = base.resources.find((resource) => resource.id === 'res-gpu-01')!;
    const idle = base.resources.find((resource) => resource.status === 'IDLE')!;
    const student = base.members.find((member) => member.id === 'member-student3')!;
    const studentName = student.nameEn || student.nameZh;
    const actor = {
      id: student.id,
      name: studentName,
      accessRole: 'STUDENT_RA' as const,
      isAdmin: false,
    };
    const claim = (resourceId: string, at: string, hours = 2): ResourceMovement => ({
      id: `movement-${resourceId}`,
      resourceId,
      type: 'CLAIM',
      actorId: student.id,
      actorName: studentName,
      hoursDelta: hours,
      at,
    });
    const applyClaim = (
      data: LabWorkspaceData,
      hours: number,
      movement: ResourceMovement
    ) => {
      const next = structuredClone(data);
      const resource = next.resources.find((item) => item.id === movement.resourceId)!;
      resource.status = 'OCCUPIED';
      resource.currentUser = studentName;
      resource.currentUserId = student.id;
      resource.currentJob = 'Test claim';
      resource.remainingHours = hours;
      resource.vramUtilPercent = 50;
      resource.updatedAt = new Date().toISOString();
      next.resourceMovements = [movement];
      return next;
    };

    const foreign = structuredClone(base);
    foreign.resourceMovements = [claim(held.id, new Date().toISOString())];
    expect(authorizeWorkspaceMutation(base, foreign, actor).ok).toBe(false);

    const staleMovement = claim(idle.id, '1999-01-01T00:00:00.000Z');
    const stale = applyClaim(base, 2, staleMovement);
    expect(authorizeWorkspaceMutation(base, stale, actor).ok).toBe(false);

    const inflatedMovement = claim(idle.id, new Date().toISOString(), 99999);
    const inflated = applyClaim(base, 99999, inflatedMovement);
    expect(authorizeWorkspaceMutation(base, inflated, actor).ok).toBe(false);

    // Rename to the holder's display name, then try to release their GPU.
    const renamed = structuredClone(base);
    const renamedMember = renamed.members.find((member) => member.id === student.id)!;
    renamedMember.nameEn = 'Student 2';
    renamedMember.nameZh = 'Student 2';
    const gpu = renamed.resources.find((resource) => resource.id === 'res-gpu-01')!;
    gpu.status = 'IDLE';
    gpu.currentUser = undefined;
    gpu.currentUserId = undefined;
    gpu.currentJob = undefined;
    gpu.remainingHours = 0;
    gpu.vramUtilPercent = 0;
    renamed.resourceMovements = [
      {
        id: 'movement-rename-release',
        resourceId: gpu.id,
        type: 'RELEASE',
        actorId: student.id,
        actorName: 'Student 2',
        hoursDelta: -12,
        at: new Date().toISOString(),
      },
    ];
    expect(authorizeWorkspaceMutation(base, renamed, actor).ok).toBe(false);
  });

  it('allows the actual holder to release their own resource', () => {
    const base = getDefaultWorkspaceData();
    const gpu = base.resources.find((resource) => resource.id === 'res-gpu-01')!;
    const student = base.members.find((member) => member.id === 'member-student2')!;
    const studentName = student.nameEn || student.nameZh;
    const next = structuredClone(base);
    const resource = next.resources.find((item) => item.id === gpu.id)!;
    resource.status = 'IDLE';
    resource.currentUser = undefined;
    resource.currentUserId = undefined;
    resource.currentJob = undefined;
    resource.remainingHours = 0;
    resource.vramUtilPercent = 0;
    resource.updatedAt = new Date().toISOString();
    next.resourceMovements = [
      {
        id: 'movement-release',
        resourceId: gpu.id,
        type: 'RELEASE',
        actorId: student.id,
        actorName: studentName,
        hoursDelta: -(gpu.remainingHours || 0),
        at: new Date().toISOString(),
      },
    ];
    expect(
      authorizeWorkspaceMutation(base, next, {
        id: student.id,
        name: studentName,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(true);

    const silentRelease = structuredClone(next);
    silentRelease.resourceMovements = [];
    expect(
      authorizeWorkspaceMutation(base, silentRelease, {
        id: student.id,
        name: studentName,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const badRelease = structuredClone(next);
    const badResource = badRelease.resources.find((item) => item.id === gpu.id)!;
    badResource.remainingHours = 720;
    badResource.vramUtilPercent = 100;
    expect(
      authorizeWorkspaceMutation(base, badRelease, {
        id: student.id,
        name: studentName,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);
  });
});
