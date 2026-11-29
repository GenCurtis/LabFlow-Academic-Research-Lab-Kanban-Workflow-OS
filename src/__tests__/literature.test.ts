import { describe, expect, it } from 'vitest';
import { getDefaultWorkspaceData } from '@/lib/store';
import { authorizeWorkspaceMutation } from '@/lib/authz';
import {
  filterLiteratureItems,
  literatureCitation,
  normalizeDoi,
  sanitizeLiteratureItems,
} from '@/utils/literature';
import type { LiteratureItem } from '@/types';

describe('literature library', () => {
  it('normalizes DOI and sanitizes malformed items', () => {
    expect(normalizeDoi('https://doi.org/10.1000/XYZ')).toBe('10.1000/XYZ');
    expect(normalizeDoi('doi: 10.1000/ABC')).toBe('10.1000/ABC');
    const items = sanitizeLiteratureItems([
      {
        id: 'lit-1',
        title: 'A paper',
        authors: 'Alice; Bob',
        year: '2024',
        venue: 'Management Science',
        doi: 'https://doi.org/10.1287/mnsc.2024.1',
        url: 'javascript:alert(1)',
        tags: ['econometrics', 'econometrics', ' theory '],
        addedById: 'member-student1',
      },
      { id: 'lit-bad', title: '', addedById: 'member-student1' },
      { id: 'lit-bad-year', title: 'Old', year: 1200, addedById: 'member-student1' },
    ]);
    expect(items).toHaveLength(2);
    expect(items[0].doi).toBe('10.1287/mnsc.2024.1');
    expect(items[0].url).toBeUndefined();
    expect(items[0].tags).toEqual(['econometrics', 'theory']);
    expect(items[1].year).toBeUndefined();
  });

  it('filters by query/project/tag and formats a citation', () => {
    const items: LiteratureItem[] = [
      {
        id: 'a',
        title: 'Digital servitization',
        authors: 'Alice',
        year: 2024,
        venue: 'Mgt Sci',
        tags: ['servitization'],
        projectId: 'proj-1',
        addedById: 'm1',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'b',
        title: 'Causal inference',
        authors: 'Bob',
        tags: ['econometrics'],
        addedById: 'm2',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    expect(filterLiteratureItems(items, { query: 'servit' })).toHaveLength(1);
    expect(filterLiteratureItems(items, { projectId: 'proj-1' })[0].id).toBe('a');
    expect(filterLiteratureItems(items, { tag: 'econometrics' })[0].id).toBe('b');
    expect(literatureCitation(items[0])).toContain('Mgt Sci');
  });

  it('allows owners to add/edit their own items and blocks forged ownership', () => {
    const base = getDefaultWorkspaceData();
    const owner = base.members.find((member) => member.id === 'member-student3')!;
    const item: LiteratureItem = {
      id: 'lit-new',
      title: 'New paper',
      authors: owner.nameEn,
      year: 2026,
      tags: [],
      projectId: base.projects[0].id,
      addedById: owner.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const next = structuredClone(base);
    next.literatureItems = [item];
    expect(
      authorizeWorkspaceMutation(base, next, {
        id: owner.id,
        name: owner.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(true);

    const forged = structuredClone(next);
    forged.literatureItems![0].addedById = 'member-student1';
    expect(
      authorizeWorkspaceMutation(base, forged, {
        id: owner.id,
        name: owner.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);

    const baseWithItem = structuredClone(next);
    const foreignEdit = structuredClone(baseWithItem);
    foreignEdit.literatureItems![0].title = 'tampered';
    expect(
      authorizeWorkspaceMutation(baseWithItem, foreignEdit, {
        id: 'member-student1',
        name: 'Student 1',
        accessRole: 'PROJECT_LEAD',
        isAdmin: false,
      }).ok
    ).toBe(false);
  });

  it('rejects literature links to unknown projects', () => {
    const base = getDefaultWorkspaceData();
    const owner = base.members.find((member) => member.id === 'member-student3')!;
    const next = structuredClone(base);
    next.literatureItems = [
      {
        id: 'lit-bad-project',
        title: 'Orphan paper',
        authors: owner.nameEn,
        tags: [],
        projectId: 'proj-missing',
        addedById: owner.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    expect(
      authorizeWorkspaceMutation(base, next, {
        id: owner.id,
        name: owner.nameEn,
        accessRole: 'STUDENT_RA',
        isAdmin: false,
      }).ok
    ).toBe(false);
  });
});
