import 'fastify';
import type { StaffRole } from '@todo/shared';
import type { users } from './db/schema';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth guard on protected routes. */
    user: typeof users.$inferSelect | null;
    authSession: { id: string; createdAt: Date } | null;
    clientIp: string;
    /** Set by the admin guard on /api/v1/admin routes. */
    staffRole: StaffRole | null;
  }
}
