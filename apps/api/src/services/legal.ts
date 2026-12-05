import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import {
  ADMIN,
  isPlaceholderEmail,
  type LegalHoldDto,
  type LegalRequestDto,
  type legalHoldCreateSchema,
  type legalListQuerySchema,
  type legalRequestCreateSchema,
  type legalRequestUpdateSchema,
} from '@todo/shared';
import type { z } from 'zod';
import type { Db } from '../db/client';
import {
  auditLogs,
  comments,
  consents,
  deletedAccounts,
  files,
  groupMembers,
  groups,
  legalHolds,
  legalRequests,
  sessions,
  tasks,
  users,
} from '../db/schema';
import type { CryptoKit } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import type { Audit, AuditContext } from './audit';
import type { FileService } from './files';

type UserRow = typeof users.$inferSelect;
type LegalRow = typeof legalRequests.$inferSelect;
const CAP = 1000;

/**
 * Requests from courts and agencies. Owner only. Recording a request reveals nothing; "Reveal"
 * and "Export" (each after a fresh 2FA code, each logged) show only the records in its scope.
 * Holds stop the daily purge from deleting what a request covers.
 */
export async function legalCounters(db: Db, now = new Date()) {
  const soon = new Date(now.getTime() + 7 * 864e5);
  const [row] = await db
    .select({
      open: sql<number>`count(*)::int`,
      dueSoon: sql<number>`count(*) FILTER (WHERE ${legalRequests.dueAt} >= ${now.toISOString()}::timestamptz AND ${legalRequests.dueAt} <= ${soon.toISOString()}::timestamptz)::int`,
      overdue: sql<number>`count(*) FILTER (WHERE ${legalRequests.dueAt} < ${now.toISOString()}::timestamptz)::int`,
    })
    .from(legalRequests)
    .where(eq(legalRequests.status, 'open'));
  return row ?? { open: 0, dueSoon: 0, overdue: 0 };
}

/** Daily job: closed requests past retention, with no active holds. */
export async function purgeLegalRequests(db: Db, now = new Date()) {
  const due = await db
    .select({ id: legalRequests.id })
    .from(legalRequests)
    .where(
      and(
        isNotNull(legalRequests.purgeAfter),
        lt(legalRequests.purgeAfter, now),
        sql`NOT EXISTS (SELECT 1 FROM legal_holds h WHERE h.legal_request_id = ${legalRequests.id} AND h.released_at IS NULL)`,
      ),
    );
  if (!due.length) return 0;
  const ids = due.map((x) => x.id);
  await db.delete(legalHolds).where(inArray(legalHolds.legalRequestId, ids));
  await db.delete(legalRequests).where(inArray(legalRequests.id, ids));
  return ids.length;
}

export function createLegalService(d: {
  db: Db;
  crypto: CryptoKit;
  audit: Audit;
  files: FileService;
}) {
  const { db, crypto } = d;

  async function nextRef() {
    const res = await db.execute<{ n: string }>(sql`SELECT nextval('legal_request_seq') AS n`);
    return `L-${new Date().getUTCFullYear()}-${String(Number(res.rows[0]!.n)).padStart(4, '0')}`;
  }

  const holdDto = (h: typeof legalHolds.$inferSelect): LegalHoldDto => ({
    id: h.id,
    legalRequestId: h.legalRequestId,
    targetType: h.targetType,
    targetId: h.targetId,
    createdAt: h.createdAt.toISOString(),
    releasedAt: h.releasedAt?.toISOString() ?? null,
  });

  async function toDto(r: LegalRow): Promise<LegalRequestDto> {
    const holds = await db
      .select()
      .from(legalHolds)
      .where(eq(legalHolds.legalRequestId, r.id))
      .orderBy(asc(legalHolds.createdAt));
    const creator = r.createdBy
      ? await db.query.users.findFirst({
          where: eq(users.id, r.createdBy),
          columns: { id: true, name: true },
        })
      : undefined;
    return {
      id: r.id,
      ref: r.ref,
      agency: r.agency,
      agencyReference: r.agencyReference,
      legalBasis: r.legalBasis,
      receivedAt: r.receivedAt.toISOString(),
      dueAt: r.dueAt?.toISOString() ?? null,
      status: r.status,
      scope: r.scope,
      notes: r.notesEncrypted ? crypto.decrypt(r.notesEncrypted) : null,
      createdBy: creator ?? null,
      createdAt: r.createdAt.toISOString(),
      closedAt: r.closedAt?.toISOString() ?? null,
      holds: holds.map(holdDto),
    };
  }

  async function load(id: string) {
    const r = await db.query.legalRequests.findFirst({ where: eq(legalRequests.id, id) });
    if (!r) throw notFound();
    return r;
  }

  /** Everything the request's scope covers, as plain JSON. */
  async function gather(r: LegalRow) {
    const s = r.scope;
    const from = s.from ? new Date(s.from) : null;
    const to = s.to ? new Date(s.to) : null;
    const inRange = (col: PgColumn): SQL | undefined =>
      and(from ? gte(col, from) : undefined, to ? lte(col, to) : undefined);
    const iso = (x: Date | null | undefined) => x?.toISOString() ?? null;
    const recording = async (fileId: string | null) => {
      if (!fileId) return null;
      const f = await db.query.files.findFirst({ where: eq(files.id, fileId) });
      if (!f) return null;
      const audio = await d.files.audioDto(f.id).catch(() => null);
      return {
        fileId: f.id,
        kind: f.kind,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        durationMs: f.durationMs,
        createdAt: iso(f.createdAt),
        /** Expires in 15 minutes. */
        url: audio?.url ?? null,
      };
    };
    const taskOut = async (t: typeof tasks.$inferSelect) => ({
      id: t.id,
      groupId: t.groupId,
      createdBy: t.createdBy,
      assigneeId: t.assigneeId,
      title: t.title,
      description: t.description,
      status: t.status,
      createdAt: iso(t.createdAt),
      updatedAt: iso(t.updatedAt),
      deletedAt: iso(t.deletedAt),
      removedAt: iso(t.removedAt),
      recording: await recording(t.audioFileId),
    });
    const commentOut = async (c: typeof comments.$inferSelect) => ({
      id: c.id,
      taskId: c.taskId,
      authorId: c.authorId,
      body: c.body,
      createdAt: iso(c.createdAt),
      editedAt: iso(c.editedAt),
      deletedAt: iso(c.deletedAt),
      removedAt: iso(c.removedAt),
      recording: await recording(c.audioFileId),
    });

    const people = [];
    for (const id of s.userIds) {
      const u = await db.query.users.findFirst({ where: eq(users.id, id) });
      if (!u) {
        people.push({ id, found: false });
        continue;
      }
      const memberships = await db
        .select({
          groupId: groupMembers.groupId,
          role: groupMembers.role,
          joinedAt: groupMembers.joinedAt,
          name: groups.name,
          kind: groups.kind,
        })
        .from(groupMembers)
        .innerJoin(groups, eq(groups.id, groupMembers.groupId))
        .where(eq(groupMembers.userId, id));
      const person: Record<string, unknown> = {
        id: u.id,
        found: true,
        name: u.name,
        email: u.emailIsPlaceholder || isPlaceholderEmail(u.email) ? null : u.email,
        emailVerified: u.emailVerified,
        phoneNumber: u.phoneNumber,
        phoneNumberVerified: u.phoneNumberVerified,
        signupIp: u.signupIp,
        locale: u.locale,
        timeZone: u.timeZone,
        createdAt: iso(u.createdAt),
        suspendedAt: iso(u.suspendedAt),
        suspensionReason: u.suspensionReason,
        consents: (await db.select().from(consents).where(eq(consents.userId, id))).map((c) => ({
          kind: c.kind,
          version: c.version,
          grantedAt: iso(c.grantedAt),
        })),
        sessions: (
          await db
            .select()
            .from(sessions)
            .where(and(eq(sessions.userId, id), inRange(sessions.createdAt)))
            .orderBy(desc(sessions.createdAt))
        ).map((x) => ({
          createdAt: iso(x.createdAt),
          lastActiveAt: iso(x.updatedAt),
          expiresAt: iso(x.expiresAt),
          ipAddress: x.ipAddress,
          userAgent: x.userAgent,
        })),
        activity: (
          await db
            .select()
            .from(auditLogs)
            .where(and(eq(auditLogs.actorUserId, id), inRange(auditLogs.createdAt)))
            .orderBy(desc(auditLogs.createdAt))
            .limit(CAP)
        ).map((a) => ({
          action: a.action,
          at: iso(a.createdAt),
          targetType: a.targetType,
          targetId: a.targetId,
          ipHash: a.ipHash,
          userAgent: a.userAgent,
        })),
        groups: memberships.map((m) => ({
          groupId: m.groupId,
          name: m.kind === 'direct' ? '(private chat)' : m.name,
          role: m.role,
          joinedAt: iso(m.joinedAt),
        })),
      };
      if (s.includeContent) {
        const ts = await db
          .select()
          .from(tasks)
          .where(and(eq(tasks.createdBy, id), inRange(tasks.createdAt)))
          .orderBy(asc(tasks.createdAt))
          .limit(CAP);
        const cs = await db
          .select()
          .from(comments)
          .where(and(eq(comments.authorId, id), inRange(comments.createdAt)))
          .orderBy(asc(comments.createdAt))
          .limit(CAP);
        person.tasks = await Promise.all(ts.map(taskOut));
        person.comments = await Promise.all(cs.map(commentOut));
      }
      people.push(person);
    }

    const deleted = s.deletedAccountIds.length
      ? await db
          .select()
          .from(deletedAccounts)
          .where(
            or(
              inArray(deletedAccounts.id, s.deletedAccountIds),
              inArray(deletedAccounts.formerUserId, s.deletedAccountIds),
            ),
          )
      : [];

    const groupOut = [];
    for (const id of s.groupIds) {
      const g = await db.query.groups.findFirst({ where: eq(groups.id, id) });
      if (!g) {
        groupOut.push({ id, found: false });
        continue;
      }
      const members = await db
        .select({
          userId: groupMembers.userId,
          role: groupMembers.role,
          joinedAt: groupMembers.joinedAt,
          name: users.name,
        })
        .from(groupMembers)
        .innerJoin(users, eq(users.id, groupMembers.userId))
        .where(eq(groupMembers.groupId, id));
      const out: Record<string, unknown> = {
        id: g.id,
        found: true,
        name: g.name,
        kind: g.kind,
        createdBy: g.createdBy,
        createdAt: iso(g.createdAt),
        deletedAt: iso(g.deletedAt),
        removedAt: iso(g.removedAt),
        members: members.map((m) => ({ ...m, joinedAt: iso(m.joinedAt) })),
      };
      if (s.includeContent) {
        const ts = await db
          .select()
          .from(tasks)
          .where(and(eq(tasks.groupId, id), inRange(tasks.createdAt)))
          .orderBy(asc(tasks.createdAt))
          .limit(CAP);
        const cs = ts.length
          ? await db
              .select()
              .from(comments)
              .where(
                and(
                  inArray(
                    comments.taskId,
                    ts.map((t) => t.id),
                  ),
                  inRange(comments.createdAt),
                ),
              )
              .orderBy(asc(comments.createdAt))
              .limit(CAP)
          : [];
        out.tasks = await Promise.all(ts.map(taskOut));
        out.comments = await Promise.all(cs.map(commentOut));
      }
      groupOut.push(out);
    }

    return {
      request: {
        ref: r.ref,
        agency: r.agency,
        agencyReference: r.agencyReference,
        legalBasis: r.legalBasis,
        scope: s,
      },
      generatedAt: new Date().toISOString(),
      people,
      deletedAccounts: deleted.map((x) => ({
        id: x.id,
        formerUserId: x.formerUserId,
        ...(JSON.parse(crypto.decrypt(x.encryptedData)) as Record<string, unknown>),
        signedUpAt: iso(x.signedUpAt),
        deletedAt: iso(x.deletedAt),
        purgeAfter: iso(x.purgeAfter),
      })),
      groups: groupOut,
    };
  }

  function closingFields(status: LegalRow['status'], current: LegalRow) {
    const closed = status !== 'open';
    if (!closed) return { closedAt: null, purgeAfter: null };
    const now = new Date();
    const purge = new Date(now);
    purge.setUTCFullYear(purge.getUTCFullYear() + ADMIN.caseRetentionYears);
    return { closedAt: current.closedAt ?? now, purgeAfter: purge };
  }

  return {
    async create(
      staff: UserRow,
      input: z.output<typeof legalRequestCreateSchema>,
      meta: AuditContext,
    ) {
      const id = newId();
      const [row] = await db
        .insert(legalRequests)
        .values({
          id,
          ref: await nextRef(),
          agency: input.agency,
          agencyReference: input.agencyReference,
          legalBasis: input.legalBasis,
          receivedAt: new Date(input.receivedAt),
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          scope: {
            userIds: input.scope.userIds,
            deletedAccountIds: input.scope.deletedAccountIds,
            groupIds: input.scope.groupIds,
            from: input.scope.from ?? null,
            to: input.scope.to ?? null,
            includeContent: input.scope.includeContent,
          },
          notesEncrypted: input.notes ? crypto.encrypt(input.notes) : null,
          createdBy: staff.id,
        })
        .returning();
      await d.audit('legal_request_create', {
        actorUserId: staff.id,
        targetType: 'legal_request',
        targetId: id,
        ...meta,
      });
      return toDto(row!);
    },

    async list(q: z.output<typeof legalListQuerySchema>) {
      const offset = q.cursor ? Number(Buffer.from(q.cursor, 'base64url').toString()) || 0 : 0;
      const rows = await db
        .select()
        .from(legalRequests)
        .where(eq(legalRequests.status, q.status === 'active' ? 'open' : q.status))
        .orderBy(
          q.status === 'active' || q.status === 'open'
            ? sql`${legalRequests.dueAt} ASC NULLS LAST`
            : desc(legalRequests.closedAt),
          desc(legalRequests.id),
        )
        .limit(q.limit + 1)
        .offset(offset);
      return {
        items: await Promise.all(rows.slice(0, q.limit).map(toDto)),
        nextCursor:
          rows.length > q.limit
            ? Buffer.from(String(offset + q.limit)).toString('base64url')
            : null,
      };
    },

    async detail(id: string) {
      return toDto(await load(id));
    },

    async update(
      staff: UserRow,
      id: string,
      input: z.output<typeof legalRequestUpdateSchema>,
      meta: AuditContext,
    ) {
      const r = await load(id);
      const set: Partial<LegalRow> = {};
      if (input.dueAt !== undefined) set.dueAt = input.dueAt ? new Date(input.dueAt) : null;
      if (input.notes !== undefined)
        set.notesEncrypted = input.notes ? crypto.encrypt(input.notes) : null;
      if (input.status && input.status !== r.status) {
        set.status = input.status;
        Object.assign(set, closingFields(input.status, r));
      }
      if (Object.keys(set).length) {
        await db.update(legalRequests).set(set).where(eq(legalRequests.id, id));
        await d.audit('legal_request_update', {
          actorUserId: staff.id,
          targetType: 'legal_request',
          targetId: id,
          metadata: { fields: Object.keys(set).filter((k) => k !== 'notesEncrypted') },
          ...meta,
        });
      }
      return toDto(await load(id));
    },

    async reveal(staff: UserRow, id: string, meta: AuditContext) {
      const r = await load(id);
      await d.audit('legal_reveal', {
        actorUserId: staff.id,
        targetType: 'legal_request',
        targetId: id,
        metadata: {
          users: r.scope.userIds.length,
          deletedAccounts: r.scope.deletedAccountIds.length,
          groups: r.scope.groupIds.length,
          includeContent: r.scope.includeContent,
        },
        ...meta,
      });
      return gather(r);
    },

    async export(staff: UserRow, id: string, meta: AuditContext) {
      const r = await load(id);
      await d.audit('legal_export', {
        actorUserId: staff.id,
        targetType: 'legal_request',
        targetId: id,
        ...meta,
      });
      return { ref: r.ref, data: await gather(r) };
    },

    async setHold(
      staff: UserRow,
      input: z.output<typeof legalHoldCreateSchema>,
      meta: AuditContext,
    ) {
      const r = await load(input.legalRequestId);
      if (r.status !== 'open') throw new AppError('conflict', 'Reopen the request to add a hold');
      const existing = await db.query.legalHolds.findFirst({
        where: and(
          eq(legalHolds.legalRequestId, r.id),
          eq(legalHolds.targetType, input.targetType),
          eq(legalHolds.targetId, input.targetId),
          isNull(legalHolds.releasedAt),
        ),
      });
      if (existing) return holdDto(existing);
      const [h] = await db
        .insert(legalHolds)
        .values({ id: newId(), ...input, createdBy: staff.id })
        .returning();
      await d.audit('legal_hold_set', {
        actorUserId: staff.id,
        targetType: input.targetType,
        targetId: input.targetId,
        metadata: { legalRequestId: r.id },
        ...meta,
      });
      return holdDto(h!);
    },

    async releaseHold(staff: UserRow, holdId: string, meta: AuditContext) {
      const [h] = await db
        .update(legalHolds)
        .set({ releasedAt: new Date(), releasedBy: staff.id })
        .where(and(eq(legalHolds.id, holdId), isNull(legalHolds.releasedAt)))
        .returning();
      if (!h) throw notFound();
      await d.audit('legal_hold_release', {
        actorUserId: staff.id,
        targetType: h.targetType,
        targetId: h.targetId,
        metadata: { legalRequestId: h.legalRequestId },
        ...meta,
      });
      return holdDto(h);
    },

    counters: (now = new Date()) => legalCounters(db, now),
    purge: (now = new Date()) => purgeLegalRequests(db, now),
  };
}
export type LegalService = ReturnType<typeof createLegalService>;
