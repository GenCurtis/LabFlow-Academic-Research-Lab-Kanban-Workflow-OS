import type { LiteratureItem } from '@/types';
import { normalizeExternalUrl } from '@/utils/venues';

const MAX_TITLE = 500;
const MAX_NOTES = 4000;
const MAX_TAGS = 12;
const MAX_ITEMS = 5000;

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeDoi(value: unknown): string | undefined {
  const raw = cleanText(value, 300)
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  return raw || undefined;
}

export function sanitizeLiteratureItems(raw: unknown): LiteratureItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, index): LiteratureItem | null => {
      const title = cleanText(item.title, MAX_TITLE);
      const addedById = cleanText(item.addedById, 200);
      if (!title || !addedById) return null;
      const yearValue =
        typeof item.year === 'number'
          ? item.year
          : typeof item.year === 'string'
          ? Number(item.year)
          : NaN;
      const year =
        Number.isFinite(yearValue) && yearValue >= 1800 && yearValue <= 2100
          ? Math.trunc(yearValue)
          : undefined;
      const tags = Array.isArray(item.tags)
        ? Array.from(
            new Set(
              item.tags
                .map((tag) => cleanText(tag, 40))
                .filter(Boolean)
            )
          ).slice(0, MAX_TAGS)
        : [];
      const now = new Date().toISOString();
      const rawId = typeof item.id === 'string' && item.id ? item.id : '';
      return {
        id: rawId || `lit-${Date.now()}-${index}`,
        title,
        authors: cleanText(item.authors, 1000),
        year,
        venue: cleanText(item.venue, 300) || undefined,
        doi: normalizeDoi(item.doi),
        url: normalizeExternalUrl(cleanText(item.url, 1000) || undefined),
        tags,
        notes: cleanText(item.notes, MAX_NOTES) || undefined,
        projectId: cleanText(item.projectId, 200) || undefined,
        taskId: cleanText(item.taskId, 200) || undefined,
        addedById,
        createdAt:
          typeof item.createdAt === 'string' && !Number.isNaN(Date.parse(item.createdAt))
            ? new Date(item.createdAt).toISOString()
            : now,
        updatedAt:
          typeof item.updatedAt === 'string' && !Number.isNaN(Date.parse(item.updatedAt))
            ? new Date(item.updatedAt).toISOString()
            : now,
      };
    })
    .filter((item): item is LiteratureItem => item !== null)
    .slice(-MAX_ITEMS);
}

export function literatureCitation(item: LiteratureItem): string {
  const parts = [item.authors, item.year ? `(${item.year})` : '', item.title, item.venue]
    .filter(Boolean)
    .join('. ');
  return item.doi ? `${parts}. https://doi.org/${item.doi}` : parts;
}

export function filterLiteratureItems(
  items: LiteratureItem[] | undefined,
  filters: { query?: string; projectId?: string; tag?: string }
): LiteratureItem[] {
  const query = (filters.query || '').trim().toLowerCase();
  return (items || []).filter((item) => {
    if (filters.projectId && item.projectId !== filters.projectId) return false;
    if (filters.tag && !item.tags.includes(filters.tag)) return false;
    if (!query) return true;
    return [item.title, item.authors, item.venue, item.doi, item.notes, item.tags.join(' ')]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query));
  });
}
