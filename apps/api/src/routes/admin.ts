import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  adminCodeSchema,
  adminReportListQuerySchema,
  adminUserSearchSchema,
  auditListQuerySchema,
  caseCreateSchema,
  caseLinkSchema,
  caseListQuerySchema,
  caseNoteSchema,
  caseReplySchema,
  caseUpdateSchema,
  legalHoldCreateSchema,
  legalListQuerySchema,
  legalRequestCreateSchema,
  legalRequestUpdateSchema,
  reportResolveSchema,
  restoreTargetSchema,
  staffCan,
  staffGrantSchema,
  suspendSchema,
  uuidSchema,
  type AdminHomeDto,
} from '@todo/shared';
import type { AppDeps } from '../app';
import type { AdminGuardOptions } from '../plugins/admin-guard';
import { auditMeta } from './context';

/**
 * /api/v1/admin. Every route goes through the admin guard (see plugins/admin-guard.ts):
 * non-staff get 404; staff need the route's permission, 2FA and a live admin session, and a
 * fresh code for sensitive actions.
 */
export function adminRoutes(app: FastifyInstance, deps: AppDeps) {
  const guard = (opts: AdminGuardOptions = {}) => ({ preHandler: deps.adminGuard(opts) });
  const id = (params: unknown, key = 'id') =>
    uuidSchema.parse((params as Record<string, string>)[key]);
  const sid = (req: FastifyRequest) => req.authSession!.id;
  const me = (req: FastifyRequest) => req.user!;
  const role = (req: FastifyRequest) => req.staffRole!;
  // Code entry is limited per IP too (on top of 5 wrong codes per person).
  const codeLimit = { rateLimit: { max: 10, timeWindow: '5 minutes' } };

  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/v1/admin')) {
      reply.header('cache-control', 'no-store');
      reply.header('x-robots-tag', 'noindex, nofollow');
    }
  });

  /* ── Staff access ── */

  app.get('/api/v1/admin/me', guard({ session: false }), async (req) =>
    deps.staff.me(me(req), role(req), sid(req)),
  );

  app.post('/api/v1/admin/2fa/setup', guard({ session: false }), async (req) =>
    deps.staff.setupTwoFactor(me(req)),
  );

  app.post(
    '/api/v1/admin/2fa/confirm',
    { ...guard({ session: false }), config: codeLimit },
    async (req) =>
      deps.staff.confirmTwoFactor(
        me(req),
        sid(req),
        adminCodeSchema.parse(req.body).code,
        auditMeta(req),
      ),
  );

  app.post(
    '/api/v1/admin/session',
    { ...guard({ session: false }), config: codeLimit },
    async (req) => {
      await deps.staff.startSession(
        me(req),
        sid(req),
        adminCodeSchema.parse(req.body).code,
        auditMeta(req),
      );
      return deps.staff.me(me(req), role(req), sid(req));
    },
  );

  app.delete('/api/v1/admin/session', guard({ session: false }), async (req, reply) => {
    await deps.staff.endSession(sid(req));
    await deps.audit('admin_session_end', { actorUserId: me(req).id, ...auditMeta(req) });
    return reply.status(204).send();
  });

  app.post('/api/v1/admin/step-up', { ...guard(), config: codeLimit }, async (req) =>
    deps.staff.stepUp(me(req), sid(req), adminCodeSchema.parse(req.body).code, auditMeta(req)),
  );

  app.post('/api/v1/admin/2fa/backup-codes', guard({ stepUp: true }), async (req) =>
    deps.staff.regenerateBackupCodes(me(req), auditMeta(req)),
  );

  app.get('/api/v1/admin/home', guard(), async (req): Promise<AdminHomeDto> => {
    const r = role(req);
    const [reports, cases, legal] = await Promise.all([
      staffCan(r, 'reports') ? deps.reports.counters() : null,
      staffCan(r, 'cases') ? deps.cases.counters(r) : null,
      staffCan(r, 'legal') ? deps.legal.counters() : null,
    ]);
    return { reports, cases, legal };
  });

  app.get('/api/v1/admin/staff', guard({ permission: 'staff' }), async () => deps.staff.list());

  app.post(
    '/api/v1/admin/staff',
    guard({ permission: 'staff', stepUp: true }),
    async (req, reply) => {
      const input = staffGrantSchema.parse(req.body);
      return reply
        .status(201)
        .send(await deps.staff.grant(me(req), input.email, input.role, auditMeta(req)));
    },
  );

  app.delete(
    '/api/v1/admin/staff/:userId',
    guard({ permission: 'staff', stepUp: true }),
    async (req, reply) => {
      await deps.staff.revoke(me(req), id(req.params, 'userId'), auditMeta(req));
      return reply.status(204).send();
    },
  );

  /* ── Reports ── */

  app.get('/api/v1/admin/reports', guard({ permission: 'reports' }), async (req) =>
    deps.reports.list(adminReportListQuerySchema.parse(req.query)),
  );

  app.get('/api/v1/admin/reports/:id', guard({ permission: 'reports' }), async (req) =>
    deps.reports.detail(id(req.params), { userId: me(req).id, meta: auditMeta(req) }),
  );

  app.post('/api/v1/admin/reports/:id/resolve', guard({ permission: 'reports' }), async (req) => {
    const input = reportResolveSchema.parse(req.body);
    const reportId = id(req.params);
    // Suspending someone needs a fresh code, wherever it's done from.
    const report = await deps.db.query.reports.findFirst({
      where: (r, { eq }) => eq(r.id, reportId),
      columns: { targetType: true },
    });
    if (input.suspendOwner || (report?.targetType === 'user' && input.action === 'remove'))
      await deps.staff.requireStepUp(sid(req));
    return deps.reports.resolve(me(req), reportId, input, auditMeta(req));
  });

  app.post(
    '/api/v1/admin/content/:type/:id/restore',
    guard({ permission: 'reports' }),
    async (req, reply) => {
      const type = restoreTargetSchema.parse((req.params as { type: string }).type);
      await deps.reports.restore(me(req), type, id(req.params), auditMeta(req));
      return reply.status(204).send();
    },
  );

  /* ── Users and groups ── */

  app.get('/api/v1/admin/users', guard({ permission: 'users' }), async (req) =>
    deps.adminUsers.search(adminUserSearchSchema.parse(req.query).q),
  );

  app.get('/api/v1/admin/users/:id', guard({ permission: 'users' }), async (req) =>
    deps.adminUsers.detail(me(req), id(req.params)),
  );

  app.post(
    '/api/v1/admin/users/:id/reveal',
    guard({ permission: 'reveal', stepUp: true }),
    async (req) => deps.adminUsers.reveal(me(req), id(req.params), auditMeta(req)),
  );

  app.post('/api/v1/admin/users/:id/unlock', guard({ permission: 'users' }), async (req, reply) => {
    await deps.adminUsers.unlock(me(req), id(req.params), auditMeta(req));
    return reply.status(204).send();
  });

  app.post('/api/v1/admin/users/:id/revoke-sessions', guard({ permission: 'users' }), async (req) =>
    deps.adminUsers.revokeSessions(me(req), id(req.params), auditMeta(req)),
  );

  app.post(
    '/api/v1/admin/users/:id/resend-verification',
    guard({ permission: 'users' }),
    async (req, reply) => {
      await deps.adminUsers.resendVerification(me(req), id(req.params), auditMeta(req));
      return reply.status(204).send();
    },
  );

  app.post(
    '/api/v1/admin/users/:id/suspend',
    guard({ permission: 'suspend', stepUp: true }),
    async (req, reply) => {
      await deps.reports.suspend(
        me(req),
        id(req.params),
        suspendSchema.parse(req.body).reason,
        auditMeta(req),
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/api/v1/admin/users/:id/unsuspend',
    guard({ permission: 'suspend' }),
    async (req, reply) => {
      await deps.reports.unsuspend(me(req), id(req.params), auditMeta(req));
      return reply.status(204).send();
    },
  );

  app.get('/api/v1/admin/groups/:id', guard({ permission: 'groups' }), async (req) =>
    deps.adminUsers.group(id(req.params)),
  );

  /* ── Cases ── */

  app.get('/api/v1/admin/cases', guard({ permission: 'cases' }), async (req) =>
    deps.cases.list(me(req), role(req), caseListQuerySchema.parse(req.query)),
  );

  app.post('/api/v1/admin/cases', guard({ permission: 'cases' }), async (req, reply) =>
    reply
      .status(201)
      .send(
        await deps.cases.createByStaff(
          me(req),
          role(req),
          caseCreateSchema.parse(req.body),
          auditMeta(req),
        ),
      ),
  );

  app.get('/api/v1/admin/cases/:id', guard({ permission: 'cases' }), async (req) =>
    deps.cases.detail(me(req), role(req), id(req.params), auditMeta(req)),
  );

  app.patch('/api/v1/admin/cases/:id', guard({ permission: 'cases' }), async (req) =>
    deps.cases.update(
      me(req),
      role(req),
      id(req.params),
      caseUpdateSchema.parse(req.body),
      auditMeta(req),
    ),
  );

  app.post('/api/v1/admin/cases/:id/notes', guard({ permission: 'cases' }), async (req) =>
    deps.cases.note(
      me(req),
      role(req),
      id(req.params),
      caseNoteSchema.parse(req.body).body,
      auditMeta(req),
    ),
  );

  app.post('/api/v1/admin/cases/:id/reply', guard({ permission: 'cases' }), async (req) =>
    deps.cases.reply(
      me(req),
      role(req),
      id(req.params),
      caseReplySchema.parse(req.body),
      auditMeta(req),
    ),
  );

  app.post('/api/v1/admin/cases/:id/links', guard({ permission: 'cases' }), async (req) =>
    deps.cases.link(
      me(req),
      role(req),
      id(req.params),
      caseLinkSchema.parse(req.body),
      auditMeta(req),
    ),
  );

  /* ── Legal requests (owner) ── */

  app.get('/api/v1/admin/legal-requests', guard({ permission: 'legal' }), async (req) =>
    deps.legal.list(legalListQuerySchema.parse(req.query)),
  );

  app.post('/api/v1/admin/legal-requests', guard({ permission: 'legal' }), async (req, reply) =>
    reply
      .status(201)
      .send(
        await deps.legal.create(me(req), legalRequestCreateSchema.parse(req.body), auditMeta(req)),
      ),
  );

  app.get('/api/v1/admin/legal-requests/:id', guard({ permission: 'legal' }), async (req) =>
    deps.legal.detail(id(req.params)),
  );

  app.patch('/api/v1/admin/legal-requests/:id', guard({ permission: 'legal' }), async (req) =>
    deps.legal.update(
      me(req),
      id(req.params),
      legalRequestUpdateSchema.parse(req.body),
      auditMeta(req),
    ),
  );

  app.post(
    '/api/v1/admin/legal-requests/:id/reveal',
    guard({ permission: 'legal', stepUp: true }),
    async (req) => deps.legal.reveal(me(req), id(req.params), auditMeta(req)),
  );

  app.post(
    '/api/v1/admin/legal-requests/:id/export',
    guard({ permission: 'legal', stepUp: true }),
    async (req, reply) => {
      const { ref, data } = await deps.legal.export(me(req), id(req.params), auditMeta(req));
      return reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="${ref}.json"`)
        .send(JSON.stringify(data, null, 2));
    },
  );

  app.post(
    '/api/v1/admin/legal-holds',
    guard({ permission: 'legal', stepUp: true }),
    async (req, reply) =>
      reply
        .status(201)
        .send(
          await deps.legal.setHold(me(req), legalHoldCreateSchema.parse(req.body), auditMeta(req)),
        ),
  );

  app.delete(
    '/api/v1/admin/legal-holds/:id',
    guard({ permission: 'legal', stepUp: true }),
    async (req) => deps.legal.releaseHold(me(req), id(req.params), auditMeta(req)),
  );

  /* ── Audit log ── */

  app.get('/api/v1/admin/audit', guard(), async (req) => {
    const q = auditListQuerySchema.parse(req.query);
    return deps.auditViewer.list(q, staffCan(role(req), 'audit_all') ? null : me(req).id);
  });

  app.post(
    '/api/v1/admin/audit/export',
    guard({ permission: 'audit_all', stepUp: true }),
    async (req, reply) => {
      const q = auditListQuerySchema.parse(req.body ?? {});
      await deps.audit('audit_export', {
        actorUserId: me(req).id,
        metadata: {
          filters: Object.keys(q).filter(
            (k) => k !== 'limit' && q[k as keyof typeof q] !== undefined,
          ),
        },
        ...auditMeta(req),
      });
      const day = new Date().toISOString().slice(0, 10);
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="audit-${day}.csv"`)
        .send(await deps.auditViewer.csv(q));
    },
  );
}
