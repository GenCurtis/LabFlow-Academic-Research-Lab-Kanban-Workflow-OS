export interface CalendarItem {
  uid: string;
  date: string; // YYYY-MM-DD
  title: string;
  description?: string;
  category?: string;
}

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    // A lone CR is a line break to many parsers; leaving it raw lets a title
    // start a new ICS property line.
    .replace(/\r\n|\r|\n/g, '\\n');
}

function foldLine(line: string): string {
  if (line.length <= 73) return line;
  const parts: string[] = [];
  let rest = line;
  parts.push(rest.slice(0, 73));
  rest = rest.slice(73);
  while (rest.length > 0) {
    parts.push(` ${rest.slice(0, 72)}`);
    rest = rest.slice(72);
  }
  return parts.join('\r\n');
}

function nextDay(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6));
  const day = Number(date.slice(6, 8));
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return `${next.getUTCFullYear()}${String(next.getUTCMonth() + 1).padStart(2, '0')}${String(
    next.getUTCDate()
  ).padStart(2, '0')}`;
}

function toIcsDate(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  return `${match[1]}${match[2]}${match[3]}`;
}

export function buildIcsCalendar(
  items: CalendarItem[],
  options?: { calendarName?: string; now?: Date }
): string {
  const now = options?.now || new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LabFlow//Academic Lab Workflow//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(options?.calendarName || 'LabFlow Deadlines')}`,
    'X-WR-TIMEZONE:UTC',
  ];

  const seen = new Set<string>();
  for (const item of items) {
    const date = toIcsDate(item.date);
    if (!date || seen.has(item.uid)) continue;
    seen.add(item.uid);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeText(item.uid)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${date}`,
      'DTEND;VALUE=DATE:' + nextDay(date),
      foldLine(`SUMMARY:${escapeText(item.title)}`),
      item.description ? foldLine(`DESCRIPTION:${escapeText(item.description)}`) : '',
      item.category ? foldLine(`CATEGORIES:${escapeText(item.category)}`) : '',
      'TRANSP:TRANSPARENT',
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return `${lines.filter(Boolean).join('\r\n')}\r\n`;
}
