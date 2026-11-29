import { describe, expect, it } from 'vitest';
import { buildIcsCalendar } from '@/utils/ical';

describe('iCal calendar feed', () => {
  it('emits all-day VEVENTs and folds/escapes fields', () => {
    const ics = buildIcsCalendar(
      [
        {
          uid: 'task-1@labflow',
          date: '2026-12-15',
          title: 'Write, review; submit',
          description: 'Line one\nLine two',
          category: 'LabFlow Task',
        },
      ],
      { now: new Date('2026-11-29T00:00:00Z') }
    );
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261215');
    expect(ics).toContain('SUMMARY:Write\\, review\\; submit');
    expect(ics).toContain('DESCRIPTION:Line one\\nLine two');
    expect(ics).toContain('END:VCALENDAR');
    expect(ics.endsWith('\r\n')).toBe(true);
  });

  it('deduplicates UIDs and skips invalid dates', () => {
    const ics = buildIcsCalendar([
      { uid: 'same', date: '2026-12-15', title: 'One' },
      { uid: 'same', date: '2026-12-16', title: 'Two' },
      { uid: 'bad', date: 'not-a-date', title: 'Bad' },
    ]);
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(1);
    expect(ics).toContain('SUMMARY:One');
    expect(ics).not.toContain('SUMMARY:Two');
  });
});
