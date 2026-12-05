export const TASK_STATUSES = ['todo', 'in_progress', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_SOURCES = ['text', 'voice'] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

/**
 * today/overdue/completed/all: everything the user can see (personal + their groups).
 * mine: assigned to me. assigned_by_me: I created it and assigned it to someone else.
 */
export const TASK_VIEWS = [
  'today',
  'mine',
  'all',
  'assigned_by_me',
  'overdue',
  'completed',
] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

export const THEMES = ['light', 'dark', 'system'] as const;
export type Theme = (typeof THEMES)[number];

export const LOCALES = ['en', 'hi'] as const;
export type AppLocale = (typeof LOCALES)[number];

export const GROUP_ROLES = ['admin', 'member'] as const;
/** 'direct' = a private space for two people (Simple mode and People), hidden from group lists. */
export const GROUP_KINDS = ['group', 'direct'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export type GroupRole = (typeof GROUP_ROLES)[number];

export const ACTIVITY_TYPES = [
  'created',
  'title_changed',
  'description_changed',
  'due_changed',
  'priority_changed',
  'status_changed',
  'assigned',
  'unassigned',
  'deleted',
  'restored',
  'removed',
  'moved',
  'commented',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

/** How long hidden (deleted/removed) content and deleted-account records are kept. */
export const RETENTION_DAYS = 180;
/** Unverified sign-ups are deleted after this many hours. */
export const UNVERIFIED_ACCOUNT_TTL_HOURS = 24;

export const OTP = {
  length: 6,
  expiresInSeconds: 300,
  maxAttempts: 5,
  resendCooldownSeconds: 60,
  maxSendsPerHour: 5,
} as const;

/**
 * Wrong passwords lock sign-in for that account *from that network* (IP) after `maxFailures`,
 * so a stranger can't lock someone else out. Spread over many networks, `accountMaxFailures`
 * within `accountWindowMinutes` locks the account itself; the owner is emailed and a password
 * reset unlocks it at once.
 */
export const LOGIN_LOCKOUT = {
  maxFailures: 10,
  lockMinutes: 15,
  accountMaxFailures: 30,
  accountWindowMinutes: 60,
} as const;

export const NOTIFICATION_TYPES = [
  'task_assigned',
  'comment_added',
  'status_changed',
  'due_soon',
  'overdue',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['in_app', 'push', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const AUDIO = {
  maxMs: 120_000,
  maxBytes: 5 * 1024 * 1024,
  /** What browsers record: WebM/Opus (Chrome, Firefox, Android), MP4/AAC (Safari, iPhone), Ogg. */
  mimeTypes: ['audio/webm', 'audio/mp4', 'audio/ogg'] as const,
} as const;
export type AudioMime = (typeof AUDIO.mimeTypes)[number];

/** Reminders: a timed task is "due soon" this long before it's due. */
export const REMINDERS = { dueSoonMinutes: 60, everyMinutes: 15 } as const;

export const INVITE_CHANNELS = ['link', 'email', 'phone'] as const;
export type InviteChannel = (typeof INVITE_CHANNELS)[number];

export const REPORT_TARGETS = ['task', 'comment', 'user', 'group'] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];

export const REPORT_REASONS = [
  'spam',
  'harassment',
  'hate',
  'sexual',
  'child_safety',
  'violence',
  'illegal',
  'impersonation',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_STATUSES = ['open', 'actioned', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** What the owner did with a report. */
export const REPORT_ACTIONS = ['remove', 'dismiss'] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];

export const GROUPS = {
  maxMembers: 50,
  maxGroupsPerUser: 50,
  /** Link/code invites. Email and phone invites are single use. */
  linkInviteDays: 7,
  linkInviteMaxUses: 20,
  targetInviteDays: 7,
  codeLength: 10,
} as const;

/** Per user per day (UTC), counted in Redis. */
export const DAILY_LIMITS = {
  invites: 20,
  smsInvites: 10,
  tasks: 200,
  comments: 300,
  reports: 20,
  voiceUploads: 100,
  /** Complaints and data requests from signed-in people. */
  grievances: 3,
} as const;
export type DailyLimitKind = keyof typeof DAILY_LIMITS;

export const LIMITS = {
  taskTitle: 200,
  taskDescription: 5000,
  name: 80,
  search: 100,
  avatarBytes: 2 * 1024 * 1024,
  passwordMin: 8,
  passwordMax: 128,
  groupName: 60,
  groupIcon: 16,
  comment: 2000,
  reportDetails: 1000,
} as const;

/* ───────────────────────── Admin panel ───────────────────────── */

/** Staff roles. Owners listed in OWNER_EMAILS are always owners. */
export const STAFF_ROLES = ['owner', 'moderator', 'support'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const ADMIN = {
  /** The admin session ends after this long without a request… */
  sessionIdleMinutes: 30,
  /** …or this long after it started, whichever comes first. */
  sessionMaxHours: 8,
  /** A fresh 2FA code unlocks sensitive actions for this long. */
  stepUpMinutes: 10,
  /** Wrong 2FA codes before a 15-minute pause. */
  codeMaxFailures: 5,
  codeLockMinutes: 15,
  backupCodes: 10,
  /** Cases and legal requests are kept this long after they close (lawyer to confirm). */
  caseRetentionYears: 3,
} as const;

/** Reports with these reasons are urgent: removal within 24 hours of the complaint. */
export const URGENT_REPORT_REASONS = ['child_safety', 'sexual'] as const;
export const REPORT_PRIORITIES = ['urgent', 'normal'] as const;
export type ReportPriority = (typeof REPORT_PRIORITIES)[number];

/** Complaints and data-rights requests ("cases"). */
export const CASE_TYPES = [
  'content_complaint',
  'intimate_imagery',
  'csam',
  'account',
  'data_access',
  'data_correction',
  'data_erasure',
  'nomination',
  'other',
] as const;
export type CaseType = (typeof CASE_TYPES)[number];
/** Moderators handle these; support handles the account and data-rights ones. */
export const CONTENT_CASE_TYPES: readonly CaseType[] = [
  'content_complaint',
  'intimate_imagery',
  'csam',
];
export const DATA_RIGHTS_CASE_TYPES: readonly CaseType[] = [
  'data_access',
  'data_correction',
  'data_erasure',
  'nomination',
];

export const CASE_STATUSES = [
  'new',
  'acknowledged',
  'in_progress',
  'waiting_on_requester',
  'resolved',
  'rejected',
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CLOSED_CASE_STATUSES: readonly CaseStatus[] = ['resolved', 'rejected'];

export const CASE_SOURCES = ['in_app', 'web', 'email', 'report', 'other'] as const;
export type CaseSource = (typeof CASE_SOURCES)[number];

export const CASE_LINK_TARGETS = ['report', 'task', 'comment', 'user', 'group', 'file'] as const;
export type CaseLinkTarget = (typeof CASE_LINK_TARGETS)[number];

export const CASE_EVENT_TYPES = [
  'note',
  'reply_sent',
  'requester_message',
  'status_changed',
  'link_added',
  'assigned',
] as const;
export type CaseEventType = (typeof CASE_EVENT_TYPES)[number];

/**
 * Legal deadlines, in one place (lawyer to confirm which apply):
 * IT Rules 2021 rule 3(2): acknowledge in 24 h, resolve in 15 days; intimate images / CSAM
 * removed within 24 h. DPDP Rules 2025 rule 14: rights requests within 90 days.
 */
export const DEADLINES = {
  ackHours: 24,
  urgentHours: 24,
  complaintDays: 15,
  dataRightsDays: 90,
} as const;

export const LEGAL_STATUSES = ['open', 'fulfilled', 'rejected', 'closed'] as const;
export type LegalStatus = (typeof LEGAL_STATUSES)[number];

export const HOLD_TARGETS = [
  'user',
  'deleted_account',
  'group',
  'task',
  'comment',
  'file',
] as const;
export type HoldTarget = (typeof HOLD_TARGETS)[number];

/** What a staff role may do. The API checks; the web hides what isn't allowed. */
export const STAFF_PERMISSIONS = [
  'reports',
  'suspend',
  'users',
  'reveal',
  'groups',
  'cases',
  'legal',
  'audit_all',
  'staff',
] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];
