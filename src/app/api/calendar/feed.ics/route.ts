import { NextRequest, NextResponse } from 'next/server';
import { getPublicWorkspaceState } from '@/lib/store';
import { getRequestActor } from '@/lib/session';
import { filterWorkspaceForViewer, type Viewer } from '@/lib/workspaceAccess';
import { buildIcsCalendar, type CalendarItem } from '@/utils/ical';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const actor = await getRequestActor(req);
  const viewer: Viewer | null = actor.member
    ? {
        id: actor.member.id,
        accessRole: actor.member.accessRole || 'STUDENT_RA',
        isAdmin: actor.isAdmin,
      }
    : actor.isAdmin
    ? { id: 'admin', accessRole: 'ADMIN_PI', isAdmin: true }
    : null;
  if (!viewer) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  const { data } = await getPublicWorkspaceState();
  const visible = filterWorkspaceForViewer(data, viewer);
  const items: CalendarItem[] = [];

  for (const project of visible.projects) {
    if (!project.submissionDeadline) continue;
    items.push({
      uid: `project-${project.id}-deadline@labflow`,
      date: project.submissionDeadline,
      title: `[Deadline] ${project.title}`,
      description: project.targetVenue ? `Target: ${project.targetVenue}` : undefined,
      category: 'LabFlow Project',
    });
  }

  for (const task of visible.tasks) {
    if (!task.deadline) continue;
    items.push({
      uid: `task-${task.id}-deadline@labflow`,
      date: task.deadline,
      title: `[Task] ${task.title}`,
      description: `${task.projectTag || ''}${task.priority ? ` · ${task.priority}` : ''}`,
      category: 'LabFlow Task',
    });
  }

  const ics = buildIcsCalendar(items, {
    calendarName: 'LabFlow Deadlines',
  });

  return new NextResponse(ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="labflow.ics"',
      'Cache-Control': 'private, no-store',
    },
  });
}
