import type { FastifyReply, FastifyRequest } from 'fastify';
import { staffCan, type StaffPermission } from '@todo/shared';
import type { AccessVerifier } from '../lib/cf-access';
import { forbidden, notFound } from '../lib/errors';
import type { StaffService } from '../services/staff';
import type { RequireUser } from './auth-guard';

export interface AdminGuardOptions {
  /** What the route needs. Staff without it get 403. */
  permission?: StaffPermission;
  /** Needs a live admin session (2FA code entered). Default true. */
  session?: boolean;
  /** Needs a fresh 2FA code (sensitive actions). */
  stepUp?: boolean;
}

/**
 * Guard for /api/v1/admin routes, in this order:
 * 1. signed in, verified, not suspended (the normal guard);
 * 2. a staff role — everyone else gets 404, as if the route didn't exist;
 * 3. when ADMIN_REQUIRE_ACCESS is on: a valid Cloudflare Access token for the same email
 *    (so calling the Railway URL directly, around Access, gets nowhere) — else 404;
 * 4. the permission for this route — else 403;
 * 5. 2FA on and a live admin session; 6. a fresh code for sensitive actions.
 */
export function createAdminGuard(d: {
  requireUser: RequireUser;
  staff: StaffService;
  verifyAccess: AccessVerifier | null;
}) {
  return function adminGuard(opts: AdminGuardOptions = {}) {
    return async function requireStaff(req: FastifyRequest, reply: FastifyReply) {
      await d.requireUser(req, reply);
      const user = req.user!;
      const role = await d.staff.roleOf(user);
      if (!role) throw notFound();
      if (d.verifyAccess) {
        const header = req.headers['cf-access-jwt-assertion'];
        const email = await d.verifyAccess(typeof header === 'string' ? header : undefined);
        if (!email || email !== user.email.toLowerCase()) throw notFound();
      }
      if (opts.permission && !staffCan(role, opts.permission)) throw forbidden();
      if (opts.session !== false) await d.staff.requireSession(user, req.authSession!.id);
      if (opts.stepUp) await d.staff.requireStepUp(req.authSession!.id);
      req.staffRole = role;
    };
  };
}
export type AdminGuard = ReturnType<typeof createAdminGuard>;
