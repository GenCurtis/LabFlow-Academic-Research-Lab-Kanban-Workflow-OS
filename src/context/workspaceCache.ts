import type { LabWorkspaceData } from '@/types';
import { sanitizeDirectRequests } from '@/utils/directRequests';
import { sanitizeLiteratureItems } from '@/utils/literature';
import { sanitizeNotificationSettings } from '@/utils/notificationPayloads';
import { sanitizeOutreachTracks } from '@/utils/outreachTracks';
import { sanitizeResourceMovements } from '@/utils/resourceMovements';
import { sanitizeChecklistTemplates } from '@/utils/templates';

/** Browser cache keys for the workspace slices and session hints. */
export const CACHE_KEYS = {
  LANG: 'labflow_lang_v3',
  CURRENT_USER: 'labflow_current_user_v3',
  STAGES: 'labflow_stages_v3',
  TASKS: 'labflow_tasks_v3',
  PROJECTS: 'labflow_projects_v3',
  MEMBERS: 'labflow_members_v3',
  VENUES: 'labflow_venues_v3',
  RESOURCES: 'labflow_resources_v3',
  RESOURCE_MOVEMENTS: 'labflow_resource_movements_v1',
  LITERATURE_ITEMS: 'labflow_literature_items_v1',
  WEEKLY_TODOS: 'labflow_weekly_todos_v3',
  DIRECT_REQUESTS: 'labflow_direct_requests_v3',
  ALLOW_PEER_ACCEPTANCE: 'labflow_peer_acceptance_v3',
  OUTREACH_TRACKS: 'labflow_outreach_tracks_v1',
  CHECKLIST_TEMPLATES: 'labflow_checklist_templates_v3',
  NOTIFICATION_SETTINGS: 'labflow_notification_settings_v3',
  DESKTOP_NOTIFY: 'labflow_desktop_notify_v1',
  PENDING_OFFLINE_SYNC: 'labflow_pending_offline_sync_v3',
  CONFLICT_BACKUP: 'labflow_conflict_backup_v1',
  LEGACY_ADMIN_PASS: 'labflow_admin_password_v3',
  LEGACY_ADMIN_UNLOCKED: 'labflow_admin_unlocked_v3',
};

export function serializeWorkspace(workspace: LabWorkspaceData): string {
  return JSON.stringify({
    stages: workspace.stages,
    tasks: workspace.tasks,
    projects: workspace.projects,
    members: workspace.members,
    venues: workspace.venues,
    resources: workspace.resources,
    resourceMovements: sanitizeResourceMovements(workspace.resourceMovements),
    literatureItems: sanitizeLiteratureItems(workspace.literatureItems),
    weeklyTodos: workspace.weeklyTodos || [],
    directRequests: sanitizeDirectRequests(workspace.directRequests),
    allowPeerAcceptance: Boolean(workspace.allowPeerAcceptance),
    outreachTracks: sanitizeOutreachTracks(workspace.outreachTracks),
    checklistTemplates: sanitizeChecklistTemplates(workspace.checklistTemplates),
    notificationSettings: sanitizeNotificationSettings(workspace.notificationSettings),
  });
}

const RECOVERY_BACKUP_LIMIT = 3;

/**
 * Keeps the last few local snapshots the server would not take (offline edits
 * superseded by a newer server copy, or a save the server rejected), so a
 * rejected change is recoverable instead of silently lost. Oldest dropped
 * first; on a storage quota error only the newest is kept.
 */
export function saveRecoveryBackup(reason: string, workspace: unknown): void {
  try {
    const raw = localStorage.getItem(CACHE_KEYS.CONFLICT_BACKUP);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const previous = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    const entry = { savedAt: new Date().toISOString(), reason, workspace };
    const next = [...previous, entry].slice(-RECOVERY_BACKUP_LIMIT);
    try {
      localStorage.setItem(CACHE_KEYS.CONFLICT_BACKUP, JSON.stringify(next));
    } catch {
      localStorage.setItem(CACHE_KEYS.CONFLICT_BACKUP, JSON.stringify([entry]));
    }
  } catch {
    // Storage unavailable (private mode, quota); nothing more we can do.
  }
}

/**
 * Sign-out on a shared computer must not leave the lab's data in this browser.
 * Keeps only device preferences (language, desktop-notification opt-in).
 */
export function clearCachedWorkspace(): void {
  const keep = new Set<string>([CACHE_KEYS.LANG, CACHE_KEYS.DESKTOP_NOTIFY]);
  for (const key of Object.values(CACHE_KEYS)) {
    if (keep.has(key)) continue;
    try {
      localStorage.removeItem(key);
    } catch {}
  }
}
