import { createHash, randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import {
  ADMIN,
  CLOSED_CASE_STATUSES,
  DATA_RIGHTS_CASE_TYPES,
  DEADLINES,
  OTP,
  caseTypesFor,
  isPlaceholderEmail,
  maskEmail,
  maskPhone,
  staffSeesCaseType,
  type CaseDetailDto,
  type CaseEventDto,
  type CaseLinkDto,
  type CaseListResponse,
  type CaseStatus,
  type CaseSummaryDto,
  type CaseType,
  type GrievanceCreatedDto,
  type MyGrievanceDto,
  type ReportReason,
  type StaffRole,
  type caseCreateSchema,
  type caseLinkSchema,
  type caseListQuerySchema,
  type caseReplySchema,
  type caseUpdateSchema,
  type grievanceCreateSchema,
} from '@todo/shared';
import { isLocale, translate, type Locale } from '@todo/i18n';
import type { z } from 'zod';
import type { Config } from '../config';
import type { Db } from '../db/client';
import {
  comments,
  files,
  grievanceCaseEvents,
  grievanceCaseLinks,
  grievanceCases,
  groupMembers,
  groups,
  reports,
  tasks,
  users,
} from '../db/schema';
import type { CryptoKit } from '../lib/crypto';
import { safeEqual } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import type { RedisClient } from '../lib/redis';
import type { Audit, AuditContext } from './audit';
import type { CommentService } from './comments';
import type { DailyLimits } from './daily-limits';
import type { EmailSender } from './email';
import type { Viewer } from './membership';
import type { OtpLimiter } from './otp-limiter';
import type { ReportService } from './reports';
import type { StaffAlerts } from './staff-alerts';
import type { StaffService } from './staff';
import type { TaskService } from './tasks';

type UserRow = typeof users.$inferSelect;
type CaseRow = typeof grievanceCases.$inferSelect;
interface Contact {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}

const HOUR = 3600 * 1000;
const URGENT_TYPES: readonly CaseType[] = ['intimate_imagery', 'csam'];
const isClosed = (s: CaseStatus) => CLOSED_CASE_STATUSES.includes(s);

/** When a case must be acknowledged and resolved, counted from when it arrived. */
export function caseDeadlines(type: CaseType, from: Date) {
  const urgent = URGENT_TYPES.includes(type);
  const resolveMs = urgent
    ? DEADLINES.urgentHours * HOUR
    : DATA_RIGHTS_CASE_TYPES.includes(type)
      ? DEADLINES.dataRightsDays * 24 * HOUR
      : DEADLINES.complaintDays * 24 * HOUR;
  return {
    priority: urgent ? ('urgent' as const) : ('normal' as const),
    ackDueAt: new Date(from.getTime() + DEADLINES.ackHours * HOUR),
    resolveDueAt: new Date(from.getTime() + resolveMs),
  };
}

/** A complaint about content that points at an item also becomes a report on it. */
const REPORT_REASON_FOR: Partial<Record<CaseType, ReportReason>> = {
  content_complaint: 'other',
  intimate_imagery: 'sexual',
  csam: 'child_safety',
};

const excerpt = (s: string | null | undefined, n = 120) =>
  !s ? '' : s.length > n ? `${s.slice(0, n - 1)}…` : s;

function overdueCaseSql(now: Date) {
  return and(
    sql`${grievanceCases.status} NOT IN ('resolved', 'rejected')`,
    or(
      lt(grievanceCases.resolveDueAt, now),
      and(isNull(grievanceCases.acknowledgedAt), lt(grievanceCases.ackDueAt, now)),
    ),
  );
}

/** Home-screen and digest counters for one role. */
export async function caseCounters(db: Db, role: StaffRole, now = new Date()) {
  const types = caseTypesFor(role);
  const endOfDay = new Date(now);
  endOfDay.setUTCHours(18, 29, 59, 999); // 23:59:59 IST
  if (endOfDay < now) endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);
  const [row] = await db
    .select({
      open: sql<number>`count(*)::int`,
      dueToday: sql<number>`count(*) FILTER (WHERE ${grievanceCases.resolveDueAt} >= ${now.toISOString()}::timestamptz AND ${grievanceCases.resolveDueAt} <= ${endOfDay.toISOString()}::timestamptz)::int`,
      overdue: sql<number>`count(*) FILTER (WHERE ${overdueCaseSql(now)})::int`,
      unassigned: sql<number>`count(*) FILTER (WHERE ${grievanceCases.assignedTo} IS NULL)::int`,
    })
    .from(grievanceCases)
    .where(
      and(
        sql`${grievanceCases.status} NOT IN ('resolved', 'rejected')`,
        inArray(grievanceCases.type, types),
      ),
    );
  return row ?? { open: 0, dueToday: 0, overdue: 0, unassigned: 0 };
}

/** Daily job: forget closed cases past their retention date. */
export async function purgeCases(db: Db, now = new Date()) {
  const gone = await db
    .delete(grievanceCases)
    .where(and(isNotNull(grievanceCases.purgeAfter), lt(grievanceCases.purgeAfter, now)))
    .returning({ id: grievanceCases.id });
  return gone.length;
}

export function createCaseService(d: {
  db: Db;
  redis: RedisClient;
  config: Config;
  crypto: CryptoKit;
  audit: Audit;
  email: EmailSender;
  limits: DailyLimits;
  otpLimiter: OtpLimiter;
  staff: StaffService;
  alerts: StaffAlerts;
  reports: ReportService;
  tasks: TaskService;
  comments: CommentService;
}) {
  const { db, crypto, config } = d;

  const realEmail = (u: UserRow) =>
    u.emailVerified && !u.emailIsPlaceholder && !isPlaceholderEmail(u.email) ? u.email : null;
  const readContact = (c: CaseRow): Contact =>
    c.requesterContact ? (JSON.parse(crypto.decrypt(c.requesterContact)) as Contact) : {};
  const localeOf = (c: CaseRow): Locale => (isLocale(c.requesterLocale) ? c.requesterLocale : 'en');

  async function nextRef(): Promise<string> {
    const res = await db.execute<{ n: string }>(sql`SELECT nextval('grievance_case_seq') AS n`);
    const n = Number(res.rows[0]!.n);
    return `G-${new Date().getUTCFullYear()}-${String(n).padStart(4, '0')}`;
  }

  async function requesterOf(c: CaseRow) {
    const u = c.requesterUserId
      ? await db.query.users.findFirst({ where: eq(users.id, c.requesterUserId) })
      : undefined;
    const contact = readContact(c);
    const email = (u && realEmail(u)) ?? contact.email ?? null;
    return { user: u, contact, email };
  }

  function formatDue(at: Date, locale: Locale, timeZone = 'Asia/Kolkata') {
    return new Intl.DateTimeFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
      dateStyle: 'long',
      timeZone,
    }).format(at);
  }

  async function sendAck(c: CaseRow) {
    const { user, email } = await requesterOf(c);
    if (!email) return false;
    const locale = localeOf(c);
    await d.email.send({
      to: email,
      purpose: 'grievance-ack',
      subject: translate(locale, 'grievanceEmail.ackSubject', { ref: c.ref }),
      text: translate(locale, user ? 'grievanceEmail.ackTextUser' : 'grievanceEmail.ackText', {
        ref: c.ref,
        date: formatDue(c.resolveDueAt, locale, user?.timeZone),
        url: `${config.APP_ORIGIN}/requests`,
      }),
    });
    return true;
  }

  async function insertCase(values: {
    type: CaseType;
    source: CaseRow['source'];
    summary: string;
    requesterUserId: string | null;
    contact: Contact | null;
    locale: Locale;
    receivedAt: Date;
  }) {
    const id = newId();
    const deadlines = caseDeadlines(values.type, values.receivedAt);
    const contact =
      values.contact && Object.values(values.contact).some(Boolean)
        ? crypto.encrypt(JSON.stringify(values.contact))
        : null;
    const [row] = await db
      .insert(grievanceCases)
      .values({
        id,
        ref: await nextRef(),
        type: values.type,
        source: values.source,
        summary: values.summary,
        requesterUserId: values.requesterUserId,
        requesterContact: contact,
        requesterLocale: values.locale,
        ...deadlines,
        createdAt: values.receivedAt,
      })
      .returning();
    return row!;
  }

  /** Acknowledge at once (email, and the reference shown on screen), then tell staff. */
  async function afterCreate(c: CaseRow, opts: { shownOnScreen: boolean }) {
    let acked = opts.shownOnScreen;
    try {
      acked = (await sendAck(c)) || acked;
    } catch {
      // The case exists either way; staff see it as not yet acknowledged.
    }
    if (acked) {
      await db
        .update(grievanceCases)
        .set({ acknowledgedAt: new Date(), status: 'acknowledged' })
        .where(eq(grievanceCases.id, c.id));
    }
    await d.alerts.newCase({ id: c.id, ref: c.ref, type: c.type, urgent: c.priority === 'urgent' });
  }

  async function addLink(
    caseId: string,
    link: z.output<typeof caseLinkSchema>,
    actorId: string | null,
  ) {
    const inserted = await db
      .insert(grievanceCaseLinks)
      .values({ id: newId(), caseId, ...link, createdBy: actorId })
      .onConflictDoNothing()
      .returning({ id: grievanceCaseLinks.id });
    if (link.targetType === 'report')
      await db
        .update(reports)
        .set({ caseId })
        .where(and(eq(reports.id, link.targetId), isNull(reports.caseId)));
    return inserted.length > 0;
  }

  /** Checks a linked item exists (staff links). */
  async function linkExists(link: z.output<typeof caseLinkSchema>) {
    const table = {
      report: reports,
      task: tasks,
      comment: comments,
      user: users,
      group: groups,
      file: files,
    }[link.targetType];
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(eq(table.id, link.targetId))
      .limit(1);
    return rows.length > 0;
  }

  /** A person can only point at things they can see. */
  async function visibleToRequester(
    viewer: Viewer,
    link: { targetType: 'task' | 'comment' | 'group' | 'user'; targetId: string },
  ) {
    switch (link.targetType) {
      case 'task':
        await d.tasks.getVisible(viewer, link.targetId);
        return;
      case 'comment':
        await d.comments.visibleComment(viewer, link.targetId);
        return;
      case 'group':
        if (!viewer.groupRoles[link.targetId]) throw notFound();
        return;
      case 'user': {
        if (link.targetId === viewer.id) return;
        const mine = Object.keys(viewer.groupRoles);
        const shared = mine.length
          ? await db
              .select({ g: groupMembers.groupId })
              .from(groupMembers)
              .where(
                and(eq(groupMembers.userId, link.targetId), inArray(groupMembers.groupId, mine)),
              )
              .limit(1)
          : [];
        if (!shared.length) throw notFound();
      }
    }
  }

  async function toSummary(
    c: CaseRow,
    names: Map<string, string>,
    now = new Date(),
  ): Promise<CaseSummaryDto> {
    const contact = readContact(c);
    const requesterName = c.requesterUserId
      ? (names.get(c.requesterUserId) ?? null)
      : (contact.name ?? null);
    let contactMasked: string | null = null;
    if (contact.email) contactMasked = maskEmail(contact.email);
    else if (contact.phone) contactMasked = maskPhone(contact.phone);
    return {
      id: c.id,
      ref: c.ref,
      type: c.type,
      source: c.source,
      status: c.status,
      priority: c.priority,
      summary: c.summary,
      requester: { userId: c.requesterUserId, name: requesterName, contactMasked },
      assignedTo: c.assignedTo ? { id: c.assignedTo, name: names.get(c.assignedTo) ?? '' } : null,
      createdAt: c.createdAt.toISOString(),
      ackDueAt: c.ackDueAt.toISOString(),
      resolveDueAt: c.resolveDueAt.toISOString(),
      acknowledgedAt: c.acknowledgedAt?.toISOString() ?? null,
      resolvedAt: c.resolvedAt?.toISOString() ?? null,
      overdue:
        !isClosed(c.status) && (c.resolveDueAt < now || (!c.acknowledgedAt && c.ackDueAt < now)),
    };
  }

  async function namesFor(rows: CaseRow[], extra: Array<string | null> = []) {
    const ids = [
      ...new Set(
        [...rows.flatMap((r) => [r.requesterUserId, r.assignedTo]), ...extra].filter(
          (x): x is string => !!x,
        ),
      ),
    ];
    if (!ids.length) return new Map<string, string>();
    const rs = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, ids));
    return new Map(rs.map((r) => [r.id, r.name]));
  }

  async function loadForStaff(role: StaffRole, id: string) {
    const c = await db.query.grievanceCases.findFirst({ where: eq(grievanceCases.id, id) });
    if (!c || !staffSeesCaseType(role, c.type)) throw notFound();
    return c;
  }

  async function linkDto(l: typeof grievanceCaseLinks.$inferSelect): Promise<CaseLinkDto> {
    const base = { id: l.id, targetType: l.targetType, targetId: l.targetId, reportId: null };
    switch (l.targetType) {
      case 'report': {
        const r = await db.query.reports.findFirst({ where: eq(reports.id, l.targetId) });
        return {
          ...base,
          reportId: r?.id ?? null,
          label: r ? `Report: ${r.reason.replace('_', ' ')} (${r.targetType})` : 'Report (gone)',
          detail: r ? r.status : null,
        };
      }
      case 'task': {
        const t = await db.query.tasks.findFirst({ where: eq(tasks.id, l.targetId) });
        return {
          ...base,
          label: t ? `Task: ${excerpt(t.title, 80)}` : 'Task (purged)',
          detail: t
            ? [t.removedAt && 'removed', t.deletedAt && 'deleted'].filter(Boolean).join(', ') ||
              null
            : null,
        };
      }
      case 'comment': {
        const c = await db.query.comments.findFirst({ where: eq(comments.id, l.targetId) });
        const author = c?.authorId
          ? await db.query.users.findFirst({
              where: eq(users.id, c.authorId),
              columns: { name: true },
            })
          : undefined;
        return {
          ...base,
          label: c
            ? `Comment: ${excerpt(c.body) || (c.audioFileId ? '(voice reply)' : '')}`
            : 'Comment (purged)',
          detail: c
            ? [author?.name, c.removedAt && 'removed', c.deletedAt && 'deleted']
                .filter(Boolean)
                .join(' · ') || null
            : null,
        };
      }
      case 'user': {
        const u = await db.query.users.findFirst({ where: eq(users.id, l.targetId) });
        return {
          ...base,
          label: u ? `Person: ${u.name}` : 'Person (deleted)',
          detail: u ? (u.suspendedAt ? 'suspended' : null) : null,
        };
      }
      case 'group': {
        const g = await db.query.groups.findFirst({ where: eq(groups.id, l.targetId) });
        return {
          ...base,
          label: g
            ? g.kind === 'direct'
              ? 'Private chat'
              : `Group: ${g.icon ?? ''} ${g.name}`.trim()
            : 'Group (purged)',
          detail: g
            ? [g.removedAt && 'removed', g.deletedAt && 'deleted'].filter(Boolean).join(', ') ||
              null
            : null,
        };
      }
      case 'file': {
        const f = await db.query.files.findFirst({ where: eq(files.id, l.targetId) });
        return {
          ...base,
          label: f ? `Recording (${f.kind.replace('_', ' ')})` : 'File (purged)',
          detail: f?.durationMs ? `${Math.round(f.durationMs / 1000)} s` : null,
        };
      }
    }
  }

  async function event(
    caseId: string,
    type: typeof grievanceCaseEvents.$inferInsert.type,
    actorId: string | null,
    body: string | null = null,
    data: Record<string, unknown> = {},
  ) {
    await db.insert(grievanceCaseEvents).values({ id: newId(), caseId, type, actorId, body, data });
    await db
      .update(grievanceCases)
      .set({ updatedAt: new Date() })
      .where(eq(grievanceCases.id, caseId));
  }

  /** Status change with its side effects. Returns the fields to set. */
  function statusChange(c: CaseRow, to: CaseStatus, resolution: string | null | undefined) {
    const now = new Date();
    const set: Partial<CaseRow> = { status: to };
    if (isClosed(to)) {
      const text = resolution ?? c.resolution;
      if (!text)
        throw new AppError('validation_failed', 'Say how it was resolved', {
          fields: { resolution: 'required' },
        });
      set.resolution = text;
      set.resolvedAt = c.resolvedAt ?? now;
      set.closedAt = now;
      const purge = new Date(now);
      purge.setUTCFullYear(purge.getUTCFullYear() + ADMIN.caseRetentionYears);
      set.purgeAfter = purge;
    } else {
      set.closedAt = null;
      set.resolvedAt = null;
      set.purgeAfter = null;
      if (to !== 'new' && !c.acknowledgedAt) set.acknowledgedAt = now;
    }
    return set;
  }

  async function detail(c: CaseRow): Promise<CaseDetailDto> {
    const evs = await db
      .select()
      .from(grievanceCaseEvents)
      .where(eq(grievanceCaseEvents.caseId, c.id))
      .orderBy(asc(grievanceCaseEvents.createdAt));
    const names = await namesFor(
      [c],
      evs.map((e) => e.actorId),
    );
    const links = await db
      .select()
      .from(grievanceCaseLinks)
      .where(eq(grievanceCaseLinks.caseId, c.id))
      .orderBy(asc(grievanceCaseLinks.createdAt));
    const { email } = await requesterOf(c);
    return {
      ...(await toSummary(c, names)),
      resolution: c.resolution,
      requesterLocale: c.requesterLocale,
      replyChannel: email ? 'email' : 'in_app',
      events: evs.map((e): CaseEventDto => ({
        id: e.id,
        type: e.type,
        actor: e.actorId ? { id: e.actorId, name: names.get(e.actorId) ?? '' } : null,
        body: e.body,
        data: e.data,
        createdAt: e.createdAt.toISOString(),
      })),
      links: await Promise.all(links.map(linkDto)),
    };
  }

  const codeKey = (email: string) => `grv:code:${crypto.keyedHash('grievance-email', email)}`;
  const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

  async function consumeCounter(key: string, max: number) {
    if (!config.RATE_LIMITS_ENABLED) return;
    const n = await d.redis.incr(key);
    if (n === 1) await d.redis.expire(key, 24 * 3600);
    if (n > max) throw new AppError('daily_limit', 'Daily limit reached (grievances)');
  }

  return {
    caseDeadlines,

    /* ── People raising a case ── */

    /** Signed-out form, step 1: a code to the email they give. */
    async sendEmailCode(email: string, locale: Locale) {
      await d.otpLimiter.check(email);
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await d.redis.set(
        codeKey(email),
        JSON.stringify({ h: hashCode(code), tries: 0 }),
        'EX',
        10 * 60,
      );
      await d.email.send({
        to: email,
        purpose: 'grievance-code',
        subject: translate(locale, 'grievanceEmail.codeSubject', { code }),
        text: translate(locale, 'grievanceEmail.codeText', { code, minutes: 10 }),
      });
    },

    async createFromUser(
      user: UserRow,
      viewer: Viewer,
      input: z.output<typeof grievanceCreateSchema>,
      meta: AuditContext,
    ): Promise<GrievanceCreatedDto> {
      if (input.link) await visibleToRequester(viewer, input.link);
      await d.limits.consume('grievances', user.id);
      const email = realEmail(user);
      const c = await insertCase({
        type: input.type,
        source: 'in_app',
        summary: input.details,
        requesterUserId: user.id,
        contact: null,
        locale: isLocale(user.locale) ? user.locale : 'en',
        receivedAt: new Date(),
      });
      if (input.link) {
        const reason = REPORT_REASON_FOR[input.type];
        // A complaint about someone else's content also goes in the reports queue, so the
        // moderation tools (remove, suspend) work on it. Your own content can't be reported.
        const aboutSelf = input.link.targetType === 'user' && input.link.targetId === user.id;
        if (reason && !aboutSelf) {
          try {
            const rep = await d.reports.create(
              viewer,
              {
                targetType: input.link.targetType,
                targetId: input.link.targetId,
                reason,
                details: `Case ${c.ref}: ${excerpt(input.details, 900)}`,
              },
              meta,
              { caseId: c.id },
            );
            await addLink(c.id, { targetType: 'report', targetId: rep.id }, user.id);
          } catch (err) {
            if (
              !(err instanceof AppError) ||
              (err.code !== 'forbidden' && err.code !== 'daily_limit')
            )
              throw err;
          }
        }
        await addLink(c.id, input.link, user.id);
      }
      await d.audit('grievance_create', {
        actorUserId: user.id,
        targetType: 'case',
        targetId: c.id,
        metadata: { type: c.type, hasEmail: !!email },
        ...meta,
      });
      await afterCreate(c, { shownOnScreen: true });
      return { ref: c.ref, resolveDueAt: c.resolveDueAt.toISOString() };
    },

    /** Signed-out form, step 2: confirmed email + the complaint. */
    async createPublic(
      input: z.output<typeof grievanceCreateSchema>,
      ip: string,
      acceptLocale: Locale,
      meta: AuditContext,
    ): Promise<GrievanceCreatedDto> {
      if (!input.email || !input.code)
        throw new AppError('validation_failed', 'Confirm your email first', {
          fields: { code: 'required' },
        });
      const raw = await d.redis.get(codeKey(input.email));
      const stored = raw ? (JSON.parse(raw) as { h: string; tries: number }) : null;
      if (!stored) throw new AppError('otp_expired', 'The code has expired');
      if (stored.tries >= OTP.maxAttempts) {
        await d.redis.del(codeKey(input.email));
        throw new AppError('too_many_attempts', 'Too many wrong codes');
      }
      if (!safeEqual(stored.h, hashCode(input.code))) {
        await d.redis.set(
          codeKey(input.email),
          JSON.stringify({ ...stored, tries: stored.tries + 1 }),
          'KEEPTTL',
        );
        throw new AppError('invalid_otp', 'That code is not right');
      }
      const day = new Date().toISOString().slice(0, 10);
      await consumeCounter(`grv:pub:${crypto.keyedHash('grievance-email', input.email)}:${day}`, 3);
      await consumeCounter(`grv:ip:${crypto.hashIp(ip) ?? 'unknown'}:${day}`, 10);
      await d.redis.del(codeKey(input.email));
      const c = await insertCase({
        type: input.type,
        source: 'web',
        summary: input.details,
        requesterUserId: null,
        contact: { name: input.name ?? null, email: input.email },
        locale: input.locale ?? acceptLocale,
        receivedAt: new Date(),
      });
      await d.audit('grievance_create', {
        actorUserId: null,
        targetType: 'case',
        targetId: c.id,
        metadata: { type: c.type, public: true },
        ...meta,
      });
      await afterCreate(c, { shownOnScreen: true });
      return { ref: c.ref, resolveDueAt: c.resolveDueAt.toISOString() };
    },

    async listMine(userId: string): Promise<MyGrievanceDto[]> {
      const rows = await db
        .select()
        .from(grievanceCases)
        .where(eq(grievanceCases.requesterUserId, userId))
        .orderBy(desc(grievanceCases.createdAt))
        .limit(50);
      return Promise.all(rows.map((c) => this.mine(c)));
    },

    /** What the requester sees: never internal notes or staff names. */
    async mine(c: CaseRow): Promise<MyGrievanceDto> {
      const evs = await db
        .select()
        .from(grievanceCaseEvents)
        .where(
          and(
            eq(grievanceCaseEvents.caseId, c.id),
            inArray(grievanceCaseEvents.type, ['reply_sent', 'requester_message']),
          ),
        )
        .orderBy(asc(grievanceCaseEvents.createdAt));
      return {
        ref: c.ref,
        type: c.type,
        status: c.status,
        details: c.summary,
        createdAt: c.createdAt.toISOString(),
        resolveDueAt: c.resolveDueAt.toISOString(),
        resolvedAt: c.resolvedAt?.toISOString() ?? null,
        resolution: isClosed(c.status) ? c.resolution : null,
        messages: evs.map((e) => ({
          from: e.type === 'requester_message' ? ('you' as const) : ('team' as const),
          body: e.body ?? '',
          at: e.createdAt.toISOString(),
        })),
      };
    },

    async getMine(userId: string, ref: string) {
      const c = await db.query.grievanceCases.findFirst({
        where: and(eq(grievanceCases.ref, ref), eq(grievanceCases.requesterUserId, userId)),
      });
      if (!c) throw notFound();
      return this.mine(c);
    },

    async messageMine(userId: string, ref: string, body: string, meta: AuditContext) {
      const c = await db.query.grievanceCases.findFirst({
        where: and(eq(grievanceCases.ref, ref), eq(grievanceCases.requesterUserId, userId)),
      });
      if (!c) throw notFound();
      if (isClosed(c.status))
        throw new AppError('conflict', 'This request is closed. Raise a new one if you need to.');
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(grievanceCaseEvents)
        .where(
          and(
            eq(grievanceCaseEvents.caseId, c.id),
            eq(grievanceCaseEvents.type, 'requester_message'),
          ),
        );
      if (n >= 30) throw new AppError('daily_limit', 'Too many messages on this request');
      await event(c.id, 'requester_message', null, body);
      if (c.status === 'waiting_on_requester')
        await db
          .update(grievanceCases)
          .set({ status: 'in_progress' })
          .where(eq(grievanceCases.id, c.id));
      await d.audit('grievance_message', {
        actorUserId: userId,
        targetType: 'case',
        targetId: c.id,
        ...meta,
      });
      await d.alerts.requesterReplied({ id: c.id, ref: c.ref, assignedTo: c.assignedTo });
      return this.getMine(userId, ref);
    },

    /* ── Staff ── */

    async createByStaff(
      staff: UserRow,
      role: StaffRole,
      input: z.output<typeof caseCreateSchema>,
      meta: AuditContext,
    ): Promise<CaseDetailDto> {
      if (!staffSeesCaseType(role, input.type)) throw new AppError('forbidden', 'Not your area');
      let requesterUserId: string | null = null;
      let locale: Locale = input.requesterLocale;
      if (input.requesterUserId) {
        const u = await db.query.users.findFirst({ where: eq(users.id, input.requesterUserId) });
        if (!u)
          throw new AppError('validation_failed', 'No such account', {
            fields: { requesterUserId: 'not_found' },
          });
        requesterUserId = u.id;
        if (isLocale(u.locale)) locale = u.locale;
      }
      for (const l of input.links)
        if (!(await linkExists(l)))
          throw new AppError('validation_failed', 'Linked item not found', {
            fields: { links: 'not_found' },
          });
      const receivedAt = input.receivedAt ? new Date(input.receivedAt) : new Date();
      if (receivedAt.getTime() > Date.now() + 60_000)
        throw new AppError('validation_failed', 'Date is in the future', {
          fields: { receivedAt: 'invalid_date' },
        });
      const c = await insertCase({
        type: input.type,
        source: input.source,
        summary: input.summary,
        requesterUserId,
        contact: {
          name: input.requesterName ?? null,
          email: input.requesterEmail ?? null,
          phone: input.requesterPhone ?? null,
        },
        locale,
        receivedAt,
      });
      for (const l of input.links) await addLink(c.id, l, staff.id);
      await d.audit('case_create', {
        actorUserId: staff.id,
        targetType: 'case',
        targetId: c.id,
        metadata: { type: c.type, source: c.source },
        ...meta,
      });
      await afterCreate(c, { shownOnScreen: false });
      return detail(await loadForStaff(role, c.id));
    },

    async list(
      staff: UserRow,
      role: StaffRole,
      q: z.output<typeof caseListQuerySchema>,
    ): Promise<CaseListResponse> {
      const types = caseTypesFor(role);
      if (q.type && !types.includes(q.type)) return { items: [], nextCursor: null };
      const offset = q.cursor ? Number(Buffer.from(q.cursor, 'base64url').toString()) || 0 : 0;
      const statusCond =
        q.status === 'open'
          ? sql`${grievanceCases.status} NOT IN ('resolved', 'rejected')`
          : q.status === 'closed'
            ? sql`${grievanceCases.status} IN ('resolved', 'rejected')`
            : eq(grievanceCases.status, q.status);
      const rows = await db
        .select()
        .from(grievanceCases)
        .where(
          and(
            statusCond,
            inArray(grievanceCases.type, q.type ? [q.type] : types),
            q.assignee === 'me'
              ? eq(grievanceCases.assignedTo, staff.id)
              : q.assignee === 'none'
                ? isNull(grievanceCases.assignedTo)
                : q.assignee
                  ? eq(grievanceCases.assignedTo, q.assignee)
                  : undefined,
            q.overdue ? overdueCaseSql(new Date()) : undefined,
          ),
        )
        .orderBy(
          ...(q.status === 'closed' || q.status === 'resolved' || q.status === 'rejected'
            ? [desc(grievanceCases.closedAt)]
            : [
                sql`CASE WHEN ${grievanceCases.priority} = 'urgent' THEN 0 ELSE 1 END`,
                asc(grievanceCases.resolveDueAt),
              ]),
          desc(grievanceCases.id),
        )
        .limit(q.limit + 1)
        .offset(offset);
      const page = rows.slice(0, q.limit);
      const names = await namesFor(page);
      return {
        items: await Promise.all(page.map((c) => toSummary(c, names))),
        nextCursor:
          rows.length > q.limit
            ? Buffer.from(String(offset + q.limit)).toString('base64url')
            : null,
      };
    },

    async detail(staff: UserRow, role: StaffRole, id: string, meta: AuditContext) {
      const c = await loadForStaff(role, id);
      await d.audit('case_view', {
        actorUserId: staff.id,
        targetType: 'case',
        targetId: id,
        ...meta,
      });
      return detail(c);
    },

    async update(
      staff: UserRow,
      role: StaffRole,
      id: string,
      input: z.output<typeof caseUpdateSchema>,
      meta: AuditContext,
    ) {
      const c = await loadForStaff(role, id);
      const set: Partial<CaseRow> = {};
      if (input.resolution !== undefined) set.resolution = input.resolution;
      if (input.priority) set.priority = input.priority;
      if (input.status && input.status !== c.status)
        Object.assign(set, statusChange(c, input.status, input.resolution));
      if (input.assignedTo !== undefined && input.assignedTo !== c.assignedTo) {
        if (input.assignedTo) {
          const team = await d.staff.list();
          const who = team.find((s) => s.userId === input.assignedTo);
          if (!who || !staffSeesCaseType(who.role, c.type))
            throw new AppError('validation_failed', 'They can’t handle this kind of case', {
              fields: { assignedTo: 'invalid' },
            });
        }
        set.assignedTo = input.assignedTo;
      }
      if (!Object.keys(set).length) return detail(c);
      await db.update(grievanceCases).set(set).where(eq(grievanceCases.id, id));
      if (set.status)
        await event(id, 'status_changed', staff.id, null, { from: c.status, to: set.status });
      if (set.assignedTo !== undefined)
        await event(id, 'assigned', staff.id, null, { to: set.assignedTo });
      await d.audit('case_update', {
        actorUserId: staff.id,
        targetType: 'case',
        targetId: id,
        metadata: { fields: Object.keys(set) },
        ...meta,
      });
      return detail(await loadForStaff(role, id));
    },

    async note(staff: UserRow, role: StaffRole, id: string, body: string, meta: AuditContext) {
      await loadForStaff(role, id);
      await event(id, 'note', staff.id, body);
      await d.audit('case_note', {
        actorUserId: staff.id,
        targetType: 'case',
        targetId: id,
        ...meta,
      });
      return detail(await loadForStaff(role, id));
    },

    /** A reply to the requester: by email when we have one, and always in "My requests". */
    async reply(
      staff: UserRow,
      role: StaffRole,
      id: string,
      input: z.output<typeof caseReplySchema>,
      meta: AuditContext,
    ) {
      const c = await loadForStaff(role, id);
      const { user, email } = await requesterOf(c);
      const locale = localeOf(c);
      if (email)
        await d.email.send({
          to: email,
          purpose: 'grievance-reply',
          subject: translate(locale, 'grievanceEmail.replySubject', { ref: c.ref }),
          text: `${input.body}\n\n${translate(
            locale,
            user ? 'grievanceEmail.replyFooterUser' : 'grievanceEmail.replyFooter',
            { ref: c.ref, url: `${config.APP_ORIGIN}/requests` },
          )}`,
        });
      await event(id, 'reply_sent', staff.id, input.body, { channel: email ? 'email' : 'in_app' });
      const set: Partial<CaseRow> = {};
      if (!c.acknowledgedAt) set.acknowledgedAt = new Date();
      if (input.status && input.status !== c.status) {
        Object.assign(
          set,
          statusChange(
            c,
            input.status,
            isClosed(input.status) ? (c.resolution ?? input.body) : undefined,
          ),
        );
      } else if (c.status === 'new' || c.status === 'acknowledged') set.status = 'in_progress';
      if (Object.keys(set).length) {
        await db.update(grievanceCases).set(set).where(eq(grievanceCases.id, id));
        if (set.status && set.status !== c.status)
          await event(id, 'status_changed', staff.id, null, { from: c.status, to: set.status });
      }
      await d.audit('case_reply', {
        actorUserId: staff.id,
        targetType: 'case',
        targetId: id,
        metadata: { channel: email ? 'email' : 'in_app' },
        ...meta,
      });
      return detail(await loadForStaff(role, id));
    },

    async link(
      staff: UserRow,
      role: StaffRole,
      id: string,
      link: z.output<typeof caseLinkSchema>,
      meta: AuditContext,
    ) {
      await loadForStaff(role, id);
      if (!(await linkExists(link))) throw notFound();
      if (await addLink(id, link, staff.id)) {
        await event(id, 'link_added', staff.id, null, link);
        await d.audit('case_link', {
          actorUserId: staff.id,
          targetType: 'case',
          targetId: id,
          metadata: { link: link.targetType },
          ...meta,
        });
      }
      return detail(await loadForStaff(role, id));
    },

    counters: (role: StaffRole, now = new Date()) => caseCounters(db, role, now),
    purge: (now = new Date()) => purgeCases(db, now),
  };
}
export type CaseService = ReturnType<typeof createCaseService>;
