import { normalizeDoi } from '@/utils/literature';

export interface DoiMetadata {
  title: string;
  authors: string;
  year?: number;
  venue?: string;
  doi: string;
  url?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function yearFromDate(value: unknown): number | undefined {
  const parts = record(value)?.['date-parts'];
  if (!Array.isArray(parts) || !Array.isArray(parts[0])) return undefined;
  const year = Number(parts[0][0]);
  return Number.isFinite(year) && year > 0 ? Math.trunc(year) : undefined;
}

export function isValidDoi(doi: string | undefined): boolean {
  return Boolean(doi && /^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(doi));
}

export function mapCrossrefWork(raw: unknown): DoiMetadata | null {
  const message = record(record(raw)?.message) || record(raw);
  if (!message) return null;
  const title = firstString(message.title);
  const doi = normalizeDoi(message.DOI);
  if (!title || !doi) return null;
  const authorList = Array.isArray(message.author) ? message.author : [];
  const authors = authorList
    .map((author) => {
      const item = record(author);
      if (!item) return '';
      const given = typeof item.given === 'string' ? item.given.trim() : '';
      const family = typeof item.family === 'string' ? item.family.trim() : '';
      return [given, family].filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join('; ');
  return {
    title: title.replace(/\s+/g, ' ').trim(),
    authors,
    year:
      yearFromDate(message['published-print']) ||
      yearFromDate(message['published-online']) ||
      yearFromDate(message.issued),
    venue: firstString(message['container-title']),
    doi,
    url: typeof message.URL === 'string' ? message.URL : `https://doi.org/${doi}`,
  };
}
