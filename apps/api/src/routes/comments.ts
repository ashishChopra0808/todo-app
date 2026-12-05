import type { FastifyInstance } from 'fastify';
import {
  commentCreateSchema,
  commentListQuerySchema,
  commentUpdateSchema,
  reportCreateSchema,
  uuidSchema,
} from '@todo/shared';
import type { AppDeps } from '../app';
import { auditMeta } from './context';

export function commentRoutes(app: FastifyInstance, deps: AppDeps) {
  const pre = { preHandler: deps.requireUser };
  const viewer = deps.viewerOf;
  const id = (params: unknown) => uuidSchema.parse((params as { id: string }).id);
  const ipHash = (req: { clientIp: string }) => deps.crypto.hashIp(req.clientIp);

  app.get('/api/v1/tasks/:id/comments', pre, async (req) =>
    deps.comments.list(await viewer(req), id(req.params), commentListQuerySchema.parse(req.query)),
  );

  app.post('/api/v1/tasks/:id/comments', pre, async (req, reply) => {
    const { comment, created } = await deps.comments.create(
      await viewer(req),
      id(req.params),
      commentCreateSchema.parse(req.body),
      ipHash(req),
    );
    return reply.status(created ? 201 : 200).send(comment);
  });

  app.patch('/api/v1/comments/:id', pre, async (req) =>
    deps.comments.update(
      await viewer(req),
      id(req.params),
      commentUpdateSchema.parse(req.body).body,
    ),
  );

  app.delete('/api/v1/comments/:id', pre, async (req, reply) => {
    await deps.comments.remove(await viewer(req), id(req.params));
    return reply.status(204).send();
  });

  app.post(
    '/api/v1/reports',
    { ...pre, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const result = await deps.reports.create(
        await viewer(req),
        reportCreateSchema.parse(req.body),
        auditMeta(req),
      );
      return reply.status(result.created ? 201 : 200).send({ id: result.id });
    },
  );
}
