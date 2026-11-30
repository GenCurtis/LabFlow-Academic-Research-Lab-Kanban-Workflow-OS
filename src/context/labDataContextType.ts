/**
 * Public shape of the LabFlow data context. Lives apart from the provider in
 * src/context/LabFlowContext.tsx so that file stays under the size ratchet.
 */
import type {
  AcademicStage,
  AccessRole,
  BlockerInfo,
  ChecklistAcceptanceTemplate,
  ChecklistItem,
  ChecklistTemplateEntry,
  DirectRequest,
  DirectRequestKind,
  DirectRequestStatus,
  LabMember,
  LabResource,
  Language,
  LiteratureItem,
  NotificationSettings,
  Priority,
  ProjectItem,
  RequestVisibility,
  ResourceMovement,
  ReverseDDLForm,
  StageConfig,
  StorageMode,
  TaskItem,
  VenuePreset,
  ViewMode,
  WeeklyTodoAcceptanceStatus,
  WeeklyTodoItem,
  WorkCategory,
} from '@/types';
import type { LocaleTranslations } from '@/locales/en';
import type { ParsedAIData } from '@/utils/aiDocumentParser';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline';

export interface LabDataContextType {
  // Locale & Translation
  language: Language;
  setLanguage: (lang: Language) => void;
  t: LocaleTranslations;

  // Storage & Sync Status
  storageMode: StorageMode;
  syncStatus: SyncStatus;
  lastSyncError: string | null;
  lastSyncedAt: string | null;
  retryServerSync: () => Promise<boolean>;

  // Stages
  stages: StageConfig[];
  addStage: (stage: StageConfig) => void;
  updateStage: (stageId: string, updates: Partial<StageConfig>) => void;
  deleteStage: (stageId: string) => void;
  restoreDefaultStages: () => void;

  // Target Venues
  venues: VenuePreset[];
  addVenue: (venue: VenuePreset) => void;
  addVenues: (items: VenuePreset[]) => number;
  updateVenue: (venueId: string, updates: Partial<VenuePreset>) => void;
  deleteVenue: (venueId: string) => void;

  // Outreach / Workshop Tracks
  outreachTracks: string[];
  addOutreachTrack: (trackName: string) => void;
  removeOutreachTrack: (trackName: string) => void;

  // Members & Current User
  members: LabMember[];
  currentUserId: string;
  setCurrentUserId: (id: string) => void;
  isHydrated: boolean;
  isAuthenticatedSession: boolean;
  loginAsMember: (
    memberId: string,
    pin: string
  ) => Promise<{ ok: boolean; error?: string }>;
  logoutMember: () => void;
  preferredViews: ViewMode[];
  defaultView: ViewMode;
  updateMyViewPreferences: (views: ViewMode[], defaultView: ViewMode) => void;
  updateMyPin: (currentPin: string, nextPin: string) => Promise<{ ok: boolean; error?: string }>;
  addMember: (member: LabMember) => void;
  updateMember: (id: string, updates: Partial<LabMember>) => void;
  deleteMember: (id: string) => void;
  mergeDuplicateMember: (sourceMemberId: string, targetMemberId: string) => void;

  // Core Data
  tasks: TaskItem[];
  allTasksCount: number;
  projects: ProjectItem[];
  resources: LabResource[];
  resourceMovements: ResourceMovement[];
  literatureItems: LiteratureItem[];
  weeklyTodos: WeeklyTodoItem[];
  directRequests: DirectRequest[];
  pendingRequestsForMeCount: number;
  allowPeerAcceptance: boolean;
  checklistTemplates: ChecklistAcceptanceTemplate[];
  notificationSettings: NotificationSettings;
  updateNotificationSettings: (patch: Partial<NotificationSettings>) => void;
  desktopNotificationsEnabled: boolean;
  desktopNotificationPermission: NotificationPermission | 'unsupported';
  toggleDesktopNotifications: () => Promise<boolean>;
  sendTestDesktopNotification: () => void;
  addProject: (project: Omit<ProjectItem, 'id'> & { id?: string }) => ProjectItem;
  updateProject: (projectId: string, updates: Partial<ProjectItem>) => void;
  deleteProject: (projectId: string) => void;

  // 1-on-1 Direct Requests & Communication
  sendDirectRequest: (input: {
    kind: DirectRequestKind;
    title: string;
    content: string;
    recipientId: string;
    visibility: RequestVisibility;
    workCategory?: WorkCategory;
    projectId?: string;
    taskId?: string;
    dueDate?: string;
    notifyChannel?: boolean;
  }) => DirectRequest | null;
  replyDirectRequest: (requestId: string, content: string) => void;
  updateDirectRequestStatus: (requestId: string, status: DirectRequestStatus) => void;
  updateDirectRequestVisibility: (requestId: string, visibility: RequestVisibility) => void;
  deleteDirectRequest: (requestId: string) => void;

  // Weekly To-Do & Acceptance Actions
  canAssignWeeklyTodo: boolean;
  addWeeklyTodo: (
    todo: Omit<WeeklyTodoItem, 'id' | 'createdAt' | 'updatedAt' | 'acceptanceStatus'> & {
      acceptanceStatus?: WeeklyTodoAcceptanceStatus;
    }
  ) => WeeklyTodoItem | null;
  assignWeeklyTodos: (params: {
    memberIds: string[];
    weekKey: string;
    title: string;
    priority?: Priority;
    projectId?: string;
    taskId?: string;
    checklistItemId?: string;
    acceptanceCriteria?: string;
  }) => number;
  updateWeeklyTodo: (todoId: string, updates: Partial<WeeklyTodoItem>) => void;
  deleteWeeklyTodo: (todoId: string) => void;
  acceptWeeklyTodo: (
    todoId: string,
    decision: 'ACCEPTED' | 'REVISION_REQUESTED',
    notes?: string
  ) => void;
  canAcceptTodo: (todo: WeeklyTodoItem) => boolean;
  pushChecklistItemToWeeklyTodo: (params: {
    task: TaskItem;
    checklistItem: ChecklistItem;
    memberId: string;
    weekKey?: string;
    acceptanceCriteria?: string;
  }) => void;
  setWorkspacePeerAcceptance: (enabled: boolean) => void;

  // Checklist & Acceptance Template Actions
  saveChecklistTemplate: (input: {
    id?: string;
    name: string;
    description?: string;
    category?: string;
    items: ChecklistTemplateEntry[];
  }) => ChecklistAcceptanceTemplate | null;
  deleteChecklistTemplate: (templateId: string) => void;
  resetChecklistTemplates: () => void;
  injectTemplateToTask: (params: {
    taskId: string;
    templateId: string;
    alsoPushWeeklyTodos?: boolean;
    weekKey?: string;
  }) => ChecklistItem[] | null;
  injectTemplateToWeeklyTodos: (params: {
    templateId: string;
    memberId?: string;
    memberIds?: string[];
    weekKey: string;
    projectId?: string;
    taskId?: string;
  }) => number;

  // AI Import
  applyAIImport: (data: ParsedAIData, mode: 'overwrite' | 'append') => void;

  // Actions
  moveTask: (taskId: string, targetStage: AcademicStage, newOrder?: number) => void;
  reorderTasks: (
    stage: AcademicStage,
    sourceIndex: number,
    destinationIndex: number,
    visibleStageTaskIds?: string[]
  ) => void;
  reportBlocker: (
    taskId: string,
    blocker: BlockerInfo,
    requestVisibility?: RequestVisibility,
    notifyChannel?: boolean
  ) => void;
  resolveBlocker: (taskId: string) => void;
  addTask: (task: Omit<TaskItem, 'id' | 'createdAt' | 'updatedAt'>) => void;
  updateTask: (taskId: string, updates: Partial<TaskItem>) => void;
  updateTaskProgress: (taskId: string, progress: number) => void;
  updateTaskDates: (taskId: string, startDate?: string, deadline?: string) => void;
  deleteTask: (taskId: string) => void;
  generateReverseDDLPipeline: (plan: ReverseDDLForm) => void;
  claimResource: (resourceId: string, currentUser: string, currentJob: string, hours: number) => void;
  releaseResource: (resourceId: string) => void;
  addResource: (res: LabResource) => void;
  updateResource: (id: string, updates: Partial<LabResource>) => void;
  deleteResource: (id: string) => void;
  addLiteratureItem: (item: LiteratureItem) => void;
  updateLiteratureItem: (id: string, updates: Partial<LiteratureItem>) => void;
  deleteLiteratureItem: (id: string) => void;
  resetToMockData: () => void;
  cleanSlateWipe: () => void;
  exportDataBackup: () => void;
  importDataBackup: (jsonStr: string) => boolean;
  generateMyWeeklyDigest: (targetMemberId?: string) => string;

  // Permissions & RBAC
  isAdminUnlocked: boolean;
  currentMember: LabMember;
  currentAccessRole: AccessRole;
  effectiveIsAdmin: boolean;
  isSysAdmin: boolean;
  unlockAdmin: (password: string, memberId?: string) => Promise<boolean>;
  lockAdmin: () => Promise<void>;
  updateAdminPassword: (newPass: string) => Promise<boolean>;
  requireAdminAuth: (action: () => void) => void;
  canEditTask: (task: TaskItem) => boolean;
  canDeleteTask: (task: TaskItem) => boolean;
  canManageLab: () => boolean;
  canEditMemberProfile: (memberId: string) => boolean;
  canAssignMemberRole: (targetMember: LabMember, nextRole?: AccessRole) => boolean;
  /** Registration is invite-only; role and email come from the invite. */
  registerNewMember: (memberData: {
    inviteToken: string;
    nameZh: string;
    nameEn: string;
    pin: string;
    preferredViews?: ViewMode[];
    defaultView?: ViewMode;
  }) => Promise<LabMember | null>;
}
