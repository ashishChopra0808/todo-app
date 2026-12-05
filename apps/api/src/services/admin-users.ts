import { and, count, desc, eq, inArray, max, or } from 'drizzle-orm';
import {
  isPlaceholderEmail,
  maskEmail,
  maskPhone,
  normalizePhone,
  type AdminGroupDto,
  type AdminUserDetailDto,
  type AdminUserSummaryDto,
} from '@todo/shared';
import type { Auth } from '../auth/auth';
import type { Db } from '../db/client';
import {
  grievanceCaseLinks,
  grievanceCases,
  groupMembers,
  groups,
  reports,
  sessions,
  tasks,
  users,
} from '../db/schema';
import { AppError, notFound } from '../lib/errors';
import type { RedisClient } from '../lib/redis';
import type { Audit, AuditContext } from './audit';
import type { StaffService } from './staff';

type UserRow = typeof users.$inferSelect;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Support tools. Exact lookups only (no browsing), contact details masked unless revealed
 * (which is logged), and never anyone's tasks, comments or recordings.
 */
export function createAdminUserService(d: {
  db: Db;
  redis: RedisClient;
  auth: Auth;
  audit: Audit;
  staff: StaffService;
}) {
  const { db } = d;
  const realEmail = (u: UserRow) =>
    u.emailIsPlaceholder || isPlaceholderEmail(u.email) ? null : u.email;

  function summary(u: UserRow): AdminUserSummaryDto {
    const email = realEmail(u);
    return {
      id: u.id,
      name: u.name,
      emailMasked: email ? maskEmail(email) : null,
      phoneMasked: u.phoneNumber ? maskPhone(u.phoneNumber) : null,
      verified: u.emailVerified || u.phoneNumberVerified,
      suspended: !!u.suspendedAt,
      createdAt: u.createdAt.toISOString(),
    };
  }

  async function load(id: string) {
    const u = await db.query.users.findFirst({ where: eq(users.id, id) });
    if (!u) throw notFound();
    return u;
  }
  function notSelf(staff: UserRow, id: string) {
    if (staff.id === id)
      throw new AppError('forbidden', 'Use your own settings for your own account');
  }

  return {
    /** Exact email, phone number or account ID. */
    async search(q: string): Promise<AdminUserSummaryDto[]> {
      const term = q.trim();
      const conds = [];
      if (UUID.test(term)) conds.push(eq(users.id, term.toLowerCase()));
      if (term.includes('@')) conds.push(eq(users.email, term.toLowerCase()));
      const phone = normalizePhone(term);
      if (phone) conds.push(eq(users.phoneNumber, phone));
      if (!conds.length) return [];
      const rows = await db.query.users.findMany({ where: or(...conds), limit: 5 });
      return rows.map(summary);
    },

    async detail(staff: UserRow, id: string): Promise<AdminUserDetailDto> {
      const u = await load(id);
      const [[g], [s], [t], [by], [against], [openAgainst], [last]] = await Promise.all([
        db.select({ n: count() }).from(groupMembers).where(eq(groupMembers.userId, id)),
        db.select({ n: count() }).from(sessions).where(eq(sessions.userId, id)),
        db.select({ n: count() }).from(tasks).where(eq(tasks.createdBy, id)),
        db.select({ n: count() }).from(reports).where(eq(reports.reporterId, id)),
        db.select({ n: count() }).from(reports).where(eq(reports.ownerId, id)),
        db
          .select({ n: count() })
          .from(reports)
          .where(and(eq(reports.ownerId, id), eq(reports.status, 'open'))),
        db
          .select({ at: max(sessions.updatedAt) })
          .from(sessions)
          .where(eq(sessions.userId, id)),
      ]);
      const recent = await db
        .select({
          id: reports.id,
          targetType: reports.targetType,
          reason: reports.reason,
          status: reports.status,
          createdAt: reports.createdAt,
        })
        .from(reports)
        .where(eq(reports.ownerId, id))
        .orderBy(desc(reports.createdAt))
        .limit(10);
      const linked = await db
        .selectDistinct({
          id: grievanceCases.id,
          ref: grievanceCases.ref,
          type: grievanceCases.type,
          status: grievanceCases.status,
          createdAt: grievanceCases.createdAt,
        })
        .from(grievanceCases)
        .leftJoin(
          grievanceCaseLinks,
          and(
            eq(grievanceCaseLinks.caseId, grievanceCases.id),
            eq(grievanceCaseLinks.targetType, 'user'),
          ),
        )
        .where(or(eq(grievanceCases.requesterUserId, id), eq(grievanceCaseLinks.targetId, id)))
        .orderBy(desc(grievanceCases.createdAt))
        .limit(10);
      return {
        ...summary(u),
        emailVerified: u.emailVerified && !!realEmail(u),
        phoneVerified: u.phoneNumberVerified,
        lockedUntil:
          u.lockedUntil && u.lockedUntil > new Date() ? u.lockedUntil.toISOString() : null,
        suspensionReason: u.suspensionReason,
        lastActiveAt: last?.at ? new Date(last.at).toISOString() : null,
        staffRole: await d.staff.roleOf(u),
        counts: {
          groups: g?.n ?? 0,
          sessions: s?.n ?? 0,
          tasksCreated: t?.n ?? 0,
          reportsBy: by?.n ?? 0,
          reportsAgainst: against?.n ?? 0,
          openReportsAgainst: openAgainst?.n ?? 0,
        },
        reportsAgainst: recent.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
        cases: linked.map(({ id: cid, ref, type, status }) => ({ id: cid, ref, type, status })),
        actionable: staff.id !== u.id,
      };
    },

    async reveal(staff: UserRow, id: string, meta: AuditContext) {
      notSelf(staff, id);
      const u = await load(id);
      await d.audit('pii_reveal', {
        actorUserId: staff.id,
        targetType: 'user',
        targetId: id,
        ...meta,
      });
      return { email: realEmail(u), phoneNumber: u.phoneNumber };
    },

    /** Clears the wrong-password lock (account-wide and per network). */
    async unlock(staff: UserRow, id: string, meta: AuditContext) {
      notSelf(staff, id);
      await load(id);
      await db
        .update(users)
        .set({ lockedUntil: null, failedLoginCount: 0 })
        .where(eq(users.id, id));
      for (const pattern of [`signin:fail:${id}:*`, `signin:lock:${id}:*`]) {
        let cursor = '0';
        do {
          const [next, keys] = await d.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
          cursor = next;
          if (keys.length) await d.redis.del(...keys);
        } while (cursor !== '0');
      }
      await d.audit('user_unlock', {
        actorUserId: staff.id,
        targetType: 'user',
        targetId: id,
        ...meta,
      });
    },

    async revokeSessions(staff: UserRow, id: string, meta: AuditContext) {
      notSelf(staff, id);
      await load(id);
      const gone = await db
        .delete(sessions)
        .where(eq(sessions.userId, id))
        .returning({ id: sessions.id });
      await d.audit('user_sessions_revoke', {
        actorUserId: staff.id,
        targetType: 'user',
        targetId: id,
        metadata: { sessions: gone.length },
        ...meta,
      });
      return { revoked: gone.length };
    },

    /** Sends a fresh sign-up code to an account whose email isn't verified yet. */
    async resendVerification(staff: UserRow, id: string, meta: AuditContext) {
      notSelf(staff, id);
      const u = await load(id);
      const email = realEmail(u);
      if (!email || u.emailVerified)
        throw new AppError('conflict', 'This account has no unverified email');
      await d.auth.api.sendVerificationOTP({ body: { email, type: 'email-verification' } });
      await d.audit('verification_resend', {
        actorUserId: staff.id,
        targetType: 'user',
        targetId: id,
        ...meta,
      });
    },

    /** Facts about a group: never its tasks. */
    async group(id: string): Promise<AdminGroupDto> {
      const g = await db.query.groups.findFirst({ where: eq(groups.id, id) });
      if (!g) throw notFound();
      const members = await db
        .select({ id: users.id, name: users.name, role: groupMembers.role })
        .from(groupMembers)
        .innerJoin(users, eq(users.id, groupMembers.userId))
        .where(eq(groupMembers.groupId, id));
      const rel = await db
        .select({
          id: reports.id,
          reason: reports.reason,
          status: reports.status,
          targetType: reports.targetType,
          createdAt: reports.createdAt,
        })
        .from(reports)
        .where(
          or(
            eq(reports.groupId, id),
            and(eq(reports.targetType, 'group'), eq(reports.targetId, id)),
          ),
        )
        .orderBy(desc(reports.createdAt))
        .limit(20);
      return {
        id: g.id,
        name: g.kind === 'direct' ? members.map((m) => m.name).join(' · ') : g.name,
        icon: g.icon,
        kind: g.kind,
        memberCount: members.length,
        admins: members
          .filter((m) => g.kind === 'direct' || m.role === 'admin')
          .map(({ id: uid, name }) => ({ id: uid, name })),
        createdAt: g.createdAt.toISOString(),
        deleted: !!g.deletedAt,
        removed: !!g.removedAt,
        reports: rel.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      };
    },

    /** Used by the case and legal screens: names for a set of user IDs. */
    async names(ids: string[]) {
      if (!ids.length) return new Map<string, string>();
      const rows = await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids));
      return new Map(rows.map((r) => [r.id, r.name]));
    },
  };
}
export type AdminUserService = ReturnType<typeof createAdminUserService>;
