export interface BibEntry {
  key: string;
  type: string;
  title: string;
  authors: string;
  year?: number;
  venue?: string;
  doi?: string;
  url?: string;
  abstract?: string;
  keywords: string[];
}

function stripOuter(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function cleanValue(value: string): string {
  return stripOuter(value)
    .replace(/[{}]/g, '')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\textendash/g, '–')
    .replace(/\\textemdash/g, '—')
    .replace(/~+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitTopLevel(value: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '"' && value[i - 1] !== '\\') quote = !quote;
    if (quote) continue;
    if (char === '{') depth += 1;
    else if (char === '}') depth = Math.max(0, depth - 1);
    else if (char === delimiter && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

function parseFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const part of splitTopLevel(body, ',')) {
    const match = part.match(/^\s*([A-Za-z][\w-]*)\s*=\s*([\s\S]*?)\s*$/);
    if (!match) continue;
    fields[match[1].toLowerCase()] = cleanValue(match[2]);
  }
  return fields;
}

function formatAuthors(raw: string): string {
  return raw
    .split(/\s+and\s+/i)
    .map((author) => {
      const clean = cleanValue(author);
      if (!clean) return '';
      const comma = clean.indexOf(',');
      if (comma === -1) return clean;
      const last = clean.slice(0, comma).trim();
      const first = clean.slice(comma + 1).trim();
      return [first, last].filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join('; ');
}

export function parseBibtex(text: string): BibEntry[] {
  const entries: BibEntry[] = [];
  let index = 0;
  while (index < text.length) {
    const at = text.indexOf('@', index);
    if (at === -1) break;
    const header = text.slice(at + 1).match(/^([A-Za-z]+)\s*\{/);
    if (!header) {
      index = at + 1;
      continue;
    }
    const type = header[1].toLowerCase();
    if (['comment', 'preamble', 'string'].includes(type)) {
      index = at + header[0].length;
      continue;
    }
    const bodyStart = at + 1 + header[0].length;
    let depth = 1;
    let i = bodyStart;
    for (; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') depth -= 1;
      if (depth === 0) break;
    }
    if (depth !== 0) break;
    const body = text.slice(bodyStart, i);
    const comma = body.indexOf(',');
    if (comma === -1) {
      index = i + 1;
      continue;
    }
    const key = body.slice(0, comma).trim();
    const fields = parseFields(body.slice(comma + 1));
    const title = fields.title || '';
    if (title) {
      const yearValue = Number(fields.year);
      entries.push({
        key: key || `bib-${entries.length + 1}`,
        type,
        title,
        authors: fields.author ? formatAuthors(fields.author) : '',
        year: Number.isFinite(yearValue) && yearValue > 0 ? yearValue : undefined,
        venue: fields.journal || fields.booktitle || fields.publisher || undefined,
        doi: fields.doi || undefined,
        url: fields.url || undefined,
        abstract: fields.abstract || undefined,
        keywords: fields.keywords
          ? fields.keywords
              .split(/[;,]/)
              .map((keyword) => keyword.trim())
              .filter(Boolean)
          : [],
      });
    }
    index = i + 1;
  }
  return entries;
}
