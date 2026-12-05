import {
  CASE_TYPES,
  CONTENT_CASE_TYPES,
  type CaseType,
  type GroupRole,
  type ReportTarget,
  type StaffPermission,
  type StaffRole,
} from './enums';

/**
 * Authorisation rules shared by the API (enforced on every request) and the UI
 * (only to hide buttons — the API is always the source of truth).
 */
export interface Actor {
  id: string;
  /** groupId → role, for active groups the actor belongs to. */
  groupRoles?: Record<string, GroupRole>;
}

export interface TaskAccessFacts {
  createdBy: string | null;
  assigneeId: string | null;
  groupId: string | null;
}

export interface GroupFacts {
  id: string;
  membersCanInvite: boolean;
}

export interface CommentFacts {
  authorId: string | null;
}

export function roleIn(actor: Actor, groupId: string | null | undefined): GroupRole | undefined {
  return groupId ? actor.groupRoles?.[groupId] : undefined;
}

export const isMember = (actor: Actor, groupId: string | null | undefined): boolean =>
  roleIn(actor, groupId) !== undefined;

export const isAdmin = (actor: Actor, groupId: string | null | undefined): boolean =>
  roleIn(actor, groupId) === 'admin';

export function canViewTask(actor: Actor, task: TaskAccessFacts): boolean {
  if (task.groupId) return isMember(actor, task.groupId);
  return task.createdBy === actor.id || task.assigneeId === actor.id;
}

/** Edit fields (including the assignee) and delete: the creator, or an admin of the task's group. */
export function canEditTask(actor: Actor, task: TaskAccessFacts): boolean {
  if (!canViewTask(actor, task)) return false;
  if (task.createdBy === actor.id) return true;
  return isAdmin(actor, task.groupId);
}

export const canDeleteTask = canEditTask;

/**
 * Mark done / undo / in progress: anyone who can edit, the assignee, and, for a group task
 * nobody is assigned to, any member (whoever did the job ticks it; the activity shows who).
 */
export function canChangeTaskStatus(actor: Actor, task: TaskAccessFacts): boolean {
  if (canEditTask(actor, task)) return true;
  if (!canViewTask(actor, task)) return false;
  if (task.assigneeId === actor.id) return true;
  return task.groupId !== null && task.assigneeId === null;
}

/** Change who a group task is assigned to. Personal tasks always belong to their creator. */
export function canAssign(actor: Actor, task: TaskAccessFacts): boolean {
  return !!task.groupId && canEditTask(actor, task);
}

/**
 * Move a task between Personal and a group, or between groups: only its creator,
 * and only into a group they belong to (`toGroupId` null = Personal).
 */
export function canMoveTask(
  actor: Actor,
  task: TaskAccessFacts,
  toGroupId: string | null,
): boolean {
  if (!canViewTask(actor, task) || task.createdBy !== actor.id) return false;
  return toGroupId === null || isMember(actor, toGroupId);
}

/** Create a task in a group (any member) or Personal (anyone). */
export const canCreateTaskIn = (actor: Actor, groupId: string | null): boolean =>
  groupId === null || isMember(actor, groupId);

/** Rename, change icon and settings, delete the group, change roles, remove members. */
export const canManageGroup = (actor: Actor, groupId: string): boolean => isAdmin(actor, groupId);

export function canInvite(actor: Actor, group: GroupFacts): boolean {
  const role = roleIn(actor, group.id);
  return role === 'admin' || (role === 'member' && group.membersCanInvite);
}

/** Admins remove anyone; everyone can remove themselves (leave). The last-admin rule is checked by the API. */
export function canRemoveMember(actor: Actor, groupId: string, userId: string): boolean {
  if (!isMember(actor, groupId)) return false;
  return userId === actor.id || isAdmin(actor, groupId);
}

export const canComment = canViewTask;

export function canEditComment(actor: Actor, comment: CommentFacts): boolean {
  return !!comment.authorId && comment.authorId === actor.id;
}

export const canDeleteComment = canEditComment;

/** Anyone who can see something can report it, except their own content and themselves. */
export function canReport(
  actor: Actor,
  target: { type: ReportTarget; ownerId: string | null },
): boolean {
  return target.ownerId !== actor.id;
}

/* ───────────────────────── Staff (admin panel) ───────────────────────── */

const STAFF_MATRIX: Record<StaffRole, readonly StaffPermission[]> = {
  owner: [
    'reports',
    'suspend',
    'users',
    'reveal',
    'groups',
    'cases',
    'legal',
    'audit_all',
    'staff',
  ],
  moderator: ['reports', 'suspend', 'groups', 'cases'],
  support: ['suspend', 'users', 'reveal', 'groups', 'cases'],
};

export function staffCan(role: StaffRole | null | undefined, permission: StaffPermission): boolean {
  return !!role && STAFF_MATRIX[role].includes(permission);
}

/** Moderators see content cases, support sees account and data cases; owners and "other" are shared. */
export function staffSeesCaseType(role: StaffRole | null | undefined, type: CaseType): boolean {
  if (!role) return false;
  if (role === 'owner' || type === 'other') return true;
  const content = CONTENT_CASE_TYPES.includes(type);
  return role === 'moderator' ? content : !content;
}

export function caseTypesFor(role: StaffRole): CaseType[] {
  return CASE_TYPES.filter((t) => staffSeesCaseType(role, t));
}
