import { and, desc, eq, gte, lt, lte, or, type SQL } from 'drizzle-orm';
import type { AuditEntryDto, AuditListResponse, auditListQuerySchema } from '@todo/shared';
import type { z } from 'zod';
import type { Db } from '../db/client';
import { auditLogs, users } from '../db/schema';

type Query = z.output<typeof auditListQuerySchema>;

/** Read-only view of the audit log. Non-owners only ever see their own actions. */
export function createAuditViewer(db: Db) {
  function where(q: Query, onlyActor: string | null): SQL | undefined {
    return and(
      onlyActor
        ? eq(auditLogs.actorUserId, onlyActor)
        : q.actor
          ? eq(auditLogs.actorUserId, q.actor)
          : undefined,
      q.action ? eq(auditLogs.action, q.action) : undefined,
      q.targetType ? eq(auditLogs.targetType, q.targetType) : undefined,
      q.targetId ? eq(auditLogs.targetId, q.targetId) : undefined,
      q.from ? gte(auditLogs.createdAt, new Date(q.from)) : undefined,
      q.to ? lte(auditLogs.createdAt, new Date(q.to)) : undefined,
    );
  }

  const select = () =>
    db
      .select({ a: auditLogs, actorName: users.name })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorUserId));

  const toDto = (x: {
    a: typeof auditLogs.$inferSelect;
    actorName: string | null;
  }): AuditEntryDto => ({
    id: x.a.id,
    action: x.a.action,
    actor: x.a.actorUserId ? { id: x.a.actorUserId, name: x.actorName ?? '' } : null,
    targetType: x.a.targetType,
    targetId: x.a.targetId,
    metadata: x.a.metadata,
    ipHash: x.a.ipHash ? x.a.ipHash.slice(0, 12) : null,
    requestId: x.a.requestId,
    createdAt: x.a.createdAt.toISOString(),
  });

  return {
    async list(q: Query, onlyActor: string | null): Promise<AuditListResponse> {
      // Keyset paging: (created_at, id) of the last row.
      let after: SQL | undefined;
      if (q.cursor) {
        const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
        if (at && id) {
          const t = new Date(at);
          after = or(
            lt(auditLogs.createdAt, t),
            and(eq(auditLogs.createdAt, t), lt(auditLogs.id, id)),
          );
        }
      }
      const rows = await select()
        .where(and(where(q, onlyActor), after))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return {
        items: page.map(toDto),
        nextCursor:
          rows.length > q.limit && last
            ? Buffer.from(`${last.a.createdAt.toISOString()}|${last.a.id}`).toString('base64url')
            : null,
      };
    },

    /** CSV of up to 50,000 matching entries, newest first. */
    async csv(q: Query): Promise<string> {
      const rows = await select()
        .where(where(q, null))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(50_000);
      const cell = (v: unknown) => {
        const s =
          v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
        // Quote everything; neutralise spreadsheet formulas.
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const head = [
        'time_utc',
        'action',
        'actor_id',
        'actor_name',
        'target_type',
        'target_id',
        'metadata',
        'ip_hash',
        'request_id',
      ];
      const lines = rows.map(({ a, actorName }) =>
        [
          a.createdAt.toISOString(),
          a.action,
          a.actorUserId,
          actorName,
          a.targetType,
          a.targetId,
          a.metadata,
          a.ipHash,
          a.requestId,
        ]
          .map(cell)
          .join(','),
      );
      return [head.join(','), ...lines].join('\r\n') + '\r\n';
    },
  };
}
export type AuditViewer = ReturnType<typeof createAuditViewer>;
