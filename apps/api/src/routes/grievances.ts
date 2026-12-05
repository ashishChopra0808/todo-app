import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  caseRefSchema,
  grievanceCreateSchema,
  grievanceEmailCodeSchema,
  grievanceMessageSchema,
} from '@todo/shared';
import { matchLocale, parseAcceptLanguage } from '@todo/i18n';
import type { AppDeps } from '../app';
import { AppError } from '../lib/errors';
import { auditMeta } from './context';

/**
 * Complaints and data requests from the people who use the app (and from anyone, signed out,
 * on the public grievance page after confirming their email with a code).
 */
export function grievanceRoutes(app: FastifyInstance, deps: AppDeps) {
  const pre = { preHandler: deps.requireUser };
  const ref = (params: unknown) => caseRefSchema.parse((params as { ref: string }).ref);

  /** The signed-in person, or null for anyone signed out, suspended or unverified. */
  async function optionalUser(req: FastifyRequest, reply: FastifyReply) {
    try {
      await deps.requireUser(req, reply);
      return req.user;
    } catch (err) {
      if (
        err instanceof AppError &&
        ['unauthenticated', 'account_suspended', 'not_verified'].includes(err.code)
      )
        return null;
      throw err;
    }
  }

  app.post(
    '/api/v1/grievances/email-code',
    { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const input = grievanceEmailCodeSchema.parse(req.body);
      const locale =
        input.locale ?? matchLocale(parseAcceptLanguage(req.headers['accept-language']));
      await deps.cases.sendEmailCode(input.email, locale);
      return reply.status(204).send();
    },
  );

  app.post(
    '/api/v1/grievances',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const input = grievanceCreateSchema.parse(req.body);
      const user = await optionalUser(req, reply);
      const result = user
        ? await deps.cases.createFromUser(user, await deps.viewerOf(req), input, auditMeta(req))
        : await deps.cases.createPublic(
            input,
            req.clientIp,
            matchLocale(parseAcceptLanguage(req.headers['accept-language'])),
            auditMeta(req),
          );
      return reply.status(201).send(result);
    },
  );

  app.get('/api/v1/me/grievances', pre, async (req) => deps.cases.listMine(req.user!.id));

  app.get('/api/v1/me/grievances/:ref', pre, async (req) =>
    deps.cases.getMine(req.user!.id, ref(req.params)),
  );

  app.post(
    '/api/v1/me/grievances/:ref/messages',
    { ...pre, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) =>
      deps.cases.messageMine(
        req.user!.id,
        ref(req.params),
        grievanceMessageSchema.parse(req.body).body,
        auditMeta(req),
      ),
  );
}
