import type {
  AppLocale,
  ActivityType,
  NotificationChannel,
  NotificationType,
  GroupKind,
  GroupRole,
  InviteChannel,
  CaseEventType,
  CaseLinkTarget,
  CaseSource,
  CaseStatus,
  CaseType,
  HoldTarget,
  LegalStatus,
  ReportAction,
  ReportPriority,
  ReportReason,
  ReportStatus,
  ReportTarget,
  TaskPriority,
  TaskSource,
  TaskStatus,
  StaffRole,
  Theme,
} from './enums';

/** Shapes returned by the API. Dates are ISO strings in UTC. */
export interface UserRef {
  id: string;
  name: string;
}

/** A person shown with their photo (assignees, members, comment authors). */
export interface PersonRef extends UserRef {
  avatarUrl: string | null;
}

export interface GroupRef {
  id: string;
  /** For a direct space: the other person's name. */
  name: string;
  icon: string | null;
  kind: GroupKind;
}

export interface MeDto {
  id: string;
  name: string;
  email: string | null;
  emailVerified: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  avatarUrl: string | null;
  locale: AppLocale;
  timeZone: string;
  theme: Theme;
  simpleMode: boolean;
  hasPassword: boolean;
  providers: string[];
  createdAt: string;
}

export interface TaskDto {
  id: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  dueHasTime: boolean;
  priority: TaskPriority;
  status: TaskStatus;
  source: TaskSource;
  groupId: string | null;
  /** null = Personal */
  group: GroupRef | null;
  createdBy: UserRef | null;
  assignee: PersonRef | null;
  commentCount: number;
  /** Voice tasks: the recording (signed URL, valid ~15 min). */
  audio: AudioDto | null;
  completedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  permissions: {
    edit: boolean;
    delete: boolean;
    changeStatus: boolean;
    assign: boolean;
    move: boolean;
    comment: boolean;
    report: boolean;
  };
}

export interface TaskListResponse {
  items: TaskDto[];
  nextCursor: string | null;
}

export interface TaskCountsDto {
  today: number;
  overdue: number;
  open: number;
}

export interface ActivityDto {
  id: string;
  type: ActivityType;
  actor: UserRef | null;
  from: unknown;
  to: unknown;
  createdAt: string;
}

export interface SessionDto {
  id: string;
  current: boolean;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface GroupDto extends GroupRef {
  role: GroupRole;
  memberCount: number;
  membersCanInvite: boolean;
  /** Up to 5 members, admins first, for avatar stacks. */
  preview: PersonRef[];
  openTaskCount: number;
  createdAt: string;
  permissions: { manage: boolean; invite: boolean };
  /** Direct spaces only: the other person. */
  person: PersonRef | null;
}

/** Someone you share a group with (People in the full app). */
export interface ContactDto extends PersonRef {
  /** Your private space with them, once either of you has sent something. */
  directGroupId: string | null;
}

export interface GroupMemberDto extends PersonRef {
  role: GroupRole;
  joinedAt: string;
}

export interface InviteDto {
  id: string;
  code: string;
  channel: InviteChannel;
  /** Masked email or phone for email/phone invites. */
  target: string | null;
  invitedBy: UserRef | null;
  maxUses: number;
  useCount: number;
  expiresAt: string;
  createdAt: string;
}

/** Shown on the join page, also to signed-out visitors: no member list. */
export interface InvitePreviewDto {
  code: string;
  group: GroupRef;
  inviterFirstName: string | null;
  memberCount: number;
  /** Email/phone invites can only be accepted by that account. */
  restricted: InviteChannel;
  /** Signed-in viewer is already a member. */
  alreadyMember: boolean;
}

export interface CommentDto {
  id: string;
  taskId: string;
  author: PersonRef | null;
  /** null when removed by a moderator, or for a voice reply without text. */
  body: string | null;
  audio: AudioDto | null;
  removed: boolean;
  editedAt: string | null;
  createdAt: string;
  permissions: { edit: boolean; delete: boolean; report: boolean };
}

export interface CommentListResponse {
  items: CommentDto[];
  nextCursor: string | null;
}

export interface AdminReportDto {
  id: string;
  targetType: ReportTarget;
  targetId: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  action: ReportAction | null;
  reporter: UserRef | null;
  createdAt: string;
  resolvedAt: string | null;
  /** How many open reports point at the same item. */
  sameTargetOpen: number;
  priority: ReportPriority;
  /** Resolve by: 24 hours for urgent reports, 15 days otherwise. */
  dueAt: string | null;
  caseId: string | null;
}

export interface AdminReportDetailDto extends AdminReportDto {
  /** The content as it was when reported. */
  snapshot: Record<string, unknown>;
  /** The content now (null if purged). */
  current: Record<string, unknown> | null;
  /** The person responsible for the content (author, creator, or the reported user). */
  owner: (UserRef & { suspended: boolean }) | null;
  group: GroupRef | null;
  /** Nearby comments or the task for context. */
  context: Array<{ label: string; text: string; at: string }>;
  /** A reported voice task or voice reply: a short-lived link to play it. */
  audio: AudioDto | null;
  /** Other reports against the same person, newest first (repeat offenders). */
  earlier: Array<{
    id: string;
    targetType: ReportTarget;
    reason: ReportReason;
    status: ReportStatus;
    createdAt: string;
  }>;
  /** The content was removed by a moderator and can be restored. */
  restorable: boolean;
}

export interface AudioDto {
  id: string;
  url: string;
  mimeType: string;
  durationMs: number | null;
}

export interface FileDto {
  id: string;
  kind: 'task_audio' | 'comment_audio';
  mimeType: string;
  sizeBytes: number;
  durationMs: number | null;
}

export interface NotificationDto {
  id: string;
  type: NotificationType;
  task: { id: string; title: string } | null;
  actor: PersonRef | null;
  /** Extra details: the new status, a comment excerpt, the group name. */
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListResponse {
  items: NotificationDto[];
  nextCursor: string | null;
  unreadCount: number;
}

export interface NotificationPreferenceDto {
  type: NotificationType;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface NotificationPreferencesDto {
  preferences: NotificationPreferenceDto[];
  /** Web push needs server keys; false until they are configured. */
  pushAvailable: boolean;
  /** Email needs a verified, real address on the account. */
  emailAvailable: boolean;
}

/* ---------- Simple mode ---------- */

/** One item in a conversation: a task (message) or a reply on it. */
export interface SimpleItemDto {
  kind: 'task' | 'reply';
  id: string;
  taskId: string;
  fromMe: boolean;
  from: PersonRef | null;
  title: string | null;
  text: string | null;
  audio: AudioDto | null;
  status: TaskDto['status'];
  /** Tasks only: assigned to me and not done yet. */
  forMe: boolean;
  unread: boolean;
  createdAt: string;
  /** Where it was said: a person (private) or a group, for "Open". */
  chat: SimpleChatRef;
}

export type SimpleChatRef = { kind: 'person'; id: string } | { kind: 'group'; id: string };

export interface SimplePersonDto extends PersonRef {
  /** Your private space with them; null until the first message. */
  groupId: string | null;
  unread: number;
}

export interface SimpleGroupDto extends GroupRef {
  memberCount: number;
  unread: number;
}

export interface SimpleHomeDto {
  /** The newest unheard message, if any. */
  newest: SimpleItemDto | null;
  /** The oldest open task given to me by someone else. */
  taskForMe: SimpleItemDto | null;
  people: SimplePersonDto[];
  groups: SimpleGroupDto[];
}

export type SimpleConversationDto =
  | { kind: 'person'; person: SimplePersonDto; items: SimpleItemDto[] }
  | { kind: 'group'; group: SimpleGroupDto; items: SimpleItemDto[] };

/* ───────────────────────── Admin panel ───────────────────────── */

export interface AdminMeDto {
  role: StaffRole;
  name: string;
  twoFactorEnabled: boolean;
  /** When the admin session ends if nothing happens (null = no admin session). */
  sessionExpiresAt: string | null;
  /** Sensitive actions are unlocked until this time (null = locked). */
  stepUpUntil: string | null;
}

export interface TwoFactorSetupDto {
  /** otpauth:// link for authenticator apps (also shown as a QR code). */
  otpauthUrl: string;
  /** The same secret, for typing in by hand. */
  secret: string;
}

export interface BackupCodesDto {
  backupCodes: string[];
}

export interface AdminHomeDto {
  reports: { urgent: number; open: number; overdue: number } | null;
  cases: { open: number; dueToday: number; overdue: number; unassigned: number } | null;
  legal: { open: number; dueSoon: number; overdue: number } | null;
}

export interface StaffDto {
  userId: string;
  name: string;
  emailMasked: string;
  role: StaffRole;
  /** Listed in OWNER_EMAILS: can't be removed here. */
  fixed: boolean;
  twoFactorEnabled: boolean;
  grantedAt: string | null;
}

export interface AdminUserSummaryDto {
  id: string;
  name: string;
  emailMasked: string | null;
  phoneMasked: string | null;
  verified: boolean;
  suspended: boolean;
  createdAt: string;
}

export interface AdminUserDetailDto extends AdminUserSummaryDto {
  emailVerified: boolean;
  phoneVerified: boolean;
  lockedUntil: string | null;
  suspensionReason: string | null;
  lastActiveAt: string | null;
  staffRole: StaffRole | null;
  counts: {
    groups: number;
    sessions: number;
    tasksCreated: number;
    reportsBy: number;
    reportsAgainst: number;
    openReportsAgainst: number;
  };
  reportsAgainst: Array<{
    id: string;
    targetType: ReportTarget;
    reason: ReportReason;
    status: ReportStatus;
    createdAt: string;
  }>;
  cases: Array<{ id: string; ref: string; type: CaseType; status: CaseStatus }>;
  /** False when this is your own account: staff can't act on themselves here. */
  actionable: boolean;
}

export interface AdminGroupDto {
  id: string;
  name: string;
  icon: string | null;
  kind: GroupKind;
  memberCount: number;
  admins: UserRef[];
  createdAt: string;
  deleted: boolean;
  removed: boolean;
  reports: Array<{
    id: string;
    reason: ReportReason;
    status: ReportStatus;
    targetType: ReportTarget;
    createdAt: string;
  }>;
}

export interface CaseSummaryDto {
  id: string;
  ref: string;
  type: CaseType;
  source: CaseSource;
  status: CaseStatus;
  priority: ReportPriority;
  summary: string;
  requester: { userId: string | null; name: string | null; contactMasked: string | null };
  assignedTo: UserRef | null;
  createdAt: string;
  ackDueAt: string;
  resolveDueAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  overdue: boolean;
}

export interface CaseEventDto {
  id: string;
  type: CaseEventType;
  actor: UserRef | null;
  /** Requester messages and replies; internal notes are staff-only. */
  body: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface CaseLinkDto {
  id: string;
  targetType: CaseLinkTarget;
  targetId: string;
  /** A short description of the linked item (title, excerpt, name). */
  label: string;
  /** Extra facts: status, removed, who wrote it. */
  detail: string | null;
  /** For a linked report: open it in the reports queue. */
  reportId: string | null;
}

export interface CaseDetailDto extends CaseSummaryDto {
  resolution: string | null;
  requesterLocale: string;
  /** Replies go by email to this masked address (null: only in the app). */
  replyChannel: 'email' | 'in_app';
  events: CaseEventDto[];
  links: CaseLinkDto[];
}

export interface CaseListResponse {
  items: CaseSummaryDto[];
  nextCursor: string | null;
}

/** What a person sees of their own complaint or request. */
export interface MyGrievanceDto {
  ref: string;
  type: CaseType;
  status: CaseStatus;
  details: string;
  createdAt: string;
  resolveDueAt: string;
  resolvedAt: string | null;
  resolution: string | null;
  messages: Array<{ from: 'you' | 'team'; body: string; at: string }>;
}

export interface GrievanceCreatedDto {
  ref: string;
  resolveDueAt: string;
}

export interface LegalRequestDto {
  id: string;
  ref: string;
  agency: string;
  agencyReference: string;
  legalBasis: string;
  receivedAt: string;
  dueAt: string | null;
  status: LegalStatus;
  scope: {
    userIds: string[];
    deletedAccountIds: string[];
    groupIds: string[];
    from: string | null;
    to: string | null;
    includeContent: boolean;
  };
  notes: string | null;
  createdBy: UserRef | null;
  createdAt: string;
  closedAt: string | null;
  holds: LegalHoldDto[];
}

export interface LegalHoldDto {
  id: string;
  legalRequestId: string;
  targetType: HoldTarget;
  targetId: string;
  createdAt: string;
  releasedAt: string | null;
}

export interface AuditEntryDto {
  id: string;
  action: string;
  actor: UserRef | null;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ipHash: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface AuditListResponse {
  items: AuditEntryDto[];
  nextCursor: string | null;
}
