import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  ADMIN,
  isPlaceholderEmail,
  maskEmail,
  staffCan,
  type AdminMeDto,
  type StaffDto,
  type StaffPermission,
  type StaffRole,
} from '@todo/shared';
import type { Config } from '../config';
import type { Db } from '../db/client';
import { staffRoles, staffTwoFactor, users } from '../db/schema';
import type { CryptoKit } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';
import type { RedisClient } from '../lib/redis';
import {
  newBackupCodes,
  newTotpSecret,
  normaliseBackupCode,
  otpauthUrl,
  verifyTotp,
} from '../lib/totp';
import type { Audit, AuditContext } from './audit';

type UserRow = typeof users.$inferSelect;

/**
 * Staff access to the admin panel:
 * - a role (OWNER_EMAILS → owner; otherwise staff_roles),
 * - two-step verification with an authenticator app (required for every staff account),
 * - an admin session in Redis, tied to the sign-in session, that ends after 30 minutes idle or
 *   8 hours in total,
 * - a "step-up": a fresh code that unlocks sensitive actions for 10 minutes.
 */
export function createStaffService(d: {
  db: Db;
  redis: RedisClient;
  config: Config;
  crypto: CryptoKit;
  audit: Audit;
}) {
  const { db, redis, config, crypto } = d;
  const idleSeconds = ADMIN.sessionIdleMinutes * 60;
  const sessionKey = (sessionId: string) => `adm:s:${sessionId}`;
  const stepUpKey = (sessionId: string) => `adm:up:${sessionId}`;
  const failKey = (userId: string) => `adm:fail:${userId}`;
  const hashBackup = (userId: string, code: string) =>
    crypto.keyedHash('staff-backup', `${userId}:${normaliseBackupCode(code)}`);

  const realEmail = (u: UserRow) =>
    u.emailVerified && !u.emailIsPlaceholder && !isPlaceholderEmail(u.email) ? u.email : null;

  function fixedOwner(u: UserRow): boolean {
    const email = realEmail(u);
    return !!email && config.OWNER_EMAILS.includes(email.toLowerCase());
  }

  async function roleOf(u: UserRow | null | undefined): Promise<StaffRole | null> {
    if (!u || u.suspendedAt) return null;
    if (fixedOwner(u)) return 'owner';
    const row = await db.query.staffRoles.findFirst({
      where: and(eq(staffRoles.userId, u.id), isNull(staffRoles.revokedAt)),
    });
    return row?.role ?? null;
  }

  async function twoFactorRow(userId: string) {
    return db.query.staffTwoFactor.findFirst({ where: eq(staffTwoFactor.userId, userId) });
  }

  /** Counts wrong codes; 5 in 15 minutes pauses code entry for that person. */
  async function checkNotLocked(userId: string) {
    const n = Number((await redis.get(failKey(userId))) ?? 0);
    if (n >= ADMIN.codeMaxFailures) {
      const ttl = await redis.ttl(failKey(userId));
      throw new AppError('too_many_attempts', 'Too many wrong codes. Try again later.', {
        retryAfterSeconds: ttl > 0 ? ttl : ADMIN.codeLockMinutes * 60,
      });
    }
  }
  async function recordFailure(userId: string, meta: AuditContext) {
    const res = await redis
      .multi()
      .incr(failKey(userId))
      .expire(failKey(userId), ADMIN.codeLockMinutes * 60, 'NX')
      .exec();
    await d.audit('admin_code_failed', {
      actorUserId: userId,
      metadata: { failures: Number(res?.[0]?.[1] ?? 0) },
      ...meta,
    });
  }

  /**
   * Checks an authenticator code (or an unused backup code, which is then used up).
   * Throws invalid_otp on a wrong code.
   */
  async function checkCode(user: UserRow, code: string, meta: AuditContext) {
    await checkNotLocked(user.id);
    const tf = await twoFactorRow(user.id);
    if (!tf?.enabledAt)
      throw new AppError('two_factor_setup_required', 'Set up two-step verification first');
    const secret = crypto.decrypt(tf.secretEncrypted);
    if (/^\d{6}$/.test(code)) {
      const step = verifyTotp(secret, code, { lastStep: tf.lastStep });
      if (step !== null) {
        // Only one request can move last_step forward: a code can't be replayed in parallel.
        const updated = await db
          .update(staffTwoFactor)
          .set({ lastStep: step })
          .where(and(eq(staffTwoFactor.userId, user.id), eq(staffTwoFactor.lastStep, tf.lastStep)))
          .returning({ userId: staffTwoFactor.userId });
        if (updated.length) {
          await redis.del(failKey(user.id));
          return { method: 'totp' as const };
        }
      }
    } else {
      const hash = hashBackup(user.id, code);
      if (tf.backupCodeHashes.includes(hash)) {
        const remaining = tf.backupCodeHashes.filter((h) => h !== hash);
        await db
          .update(staffTwoFactor)
          .set({ backupCodeHashes: remaining })
          .where(eq(staffTwoFactor.userId, user.id));
        await redis.del(failKey(user.id));
        await d.audit('admin_backup_code_used', {
          actorUserId: user.id,
          metadata: { remaining: remaining.length },
          ...meta,
        });
        return { method: 'backup' as const };
      }
    }
    await recordFailure(user.id, meta);
    throw new AppError('invalid_otp', 'That code is not right');
  }

  async function newBackupSet(userId: string) {
    const codes = newBackupCodes(ADMIN.backupCodes);
    await db
      .update(staffTwoFactor)
      .set({ backupCodeHashes: codes.map((c) => hashBackup(userId, c)) })
      .where(eq(staffTwoFactor.userId, userId));
    return codes;
  }

  async function startSession(userId: string, sessionId: string) {
    const startedAt = Date.now();
    await redis.set(
      sessionKey(sessionId),
      JSON.stringify({ userId, startedAt }),
      'EX',
      idleSeconds,
    );
    return startedAt;
  }

  /** The admin session, refreshed (sliding 30 minutes), or null. */
  async function activeSession(userId: string, sessionId: string) {
    const raw = await redis.get(sessionKey(sessionId));
    if (!raw) return null;
    const s = JSON.parse(raw) as { userId: string; startedAt: number };
    if (s.userId !== userId || Date.now() - s.startedAt > ADMIN.sessionMaxHours * 3600 * 1000) {
      await redis.del(sessionKey(sessionId), stepUpKey(sessionId));
      return null;
    }
    await redis.expire(sessionKey(sessionId), idleSeconds);
    const maxEnd = s.startedAt + ADMIN.sessionMaxHours * 3600 * 1000;
    return { startedAt: s.startedAt, expiresAt: Math.min(Date.now() + idleSeconds * 1000, maxEnd) };
  }

  async function stepUpUntil(sessionId: string): Promise<number | null> {
    const ttl = await redis.pttl(stepUpKey(sessionId));
    return ttl > 0 ? Date.now() + ttl : null;
  }

  return {
    roleOf,
    fixedOwner,
    can: (role: StaffRole | null, permission: StaffPermission) => staffCan(role, permission),

    async me(user: UserRow, role: StaffRole, sessionId: string): Promise<AdminMeDto> {
      const tf = await twoFactorRow(user.id);
      const session = tf?.enabledAt ? await activeSession(user.id, sessionId) : null;
      const up = session ? await stepUpUntil(sessionId) : null;
      return {
        role,
        name: user.name,
        twoFactorEnabled: !!tf?.enabledAt,
        sessionExpiresAt: session ? new Date(session.expiresAt).toISOString() : null,
        stepUpUntil: up ? new Date(up).toISOString() : null,
      };
    },

    /** Throws unless 2FA is on and the admin session is live (and refreshes it). */
    async requireSession(user: UserRow, sessionId: string) {
      const tf = await twoFactorRow(user.id);
      if (!tf?.enabledAt)
        throw new AppError('two_factor_setup_required', 'Set up two-step verification first');
      const s = await activeSession(user.id, sessionId);
      if (!s) throw new AppError('admin_session_required', 'Enter a code to continue');
    },

    async requireStepUp(sessionId: string) {
      if (!(await stepUpUntil(sessionId)))
        throw new AppError('step_up_required', 'Enter a fresh code for this action');
    },

    /** Starts (or restarts) 2FA setup. Refused once 2FA is on. */
    async setupTwoFactor(user: UserRow) {
      const tf = await twoFactorRow(user.id);
      if (tf?.enabledAt) throw new AppError('conflict', 'Two-step verification is already on');
      const secret = newTotpSecret();
      await db
        .insert(staffTwoFactor)
        .values({ userId: user.id, secretEncrypted: crypto.encrypt(secret) })
        .onConflictDoUpdate({
          target: staffTwoFactor.userId,
          set: { secretEncrypted: crypto.encrypt(secret), lastStep: 0, backupCodeHashes: [] },
        });
      const account = realEmail(user) ?? user.name;
      return {
        secret,
        otpauthUrl: otpauthUrl({ issuer: 'ToDo admin', account, secret }),
      };
    },

    /** Confirms setup with a first code: turns 2FA on, returns backup codes, starts a session. */
    async confirmTwoFactor(user: UserRow, sessionId: string, code: string, meta: AuditContext) {
      await checkNotLocked(user.id);
      const tf = await twoFactorRow(user.id);
      if (!tf) throw new AppError('conflict', 'Start the setup first');
      if (tf.enabledAt) throw new AppError('conflict', 'Two-step verification is already on');
      const step = verifyTotp(crypto.decrypt(tf.secretEncrypted), code);
      if (step === null) {
        await recordFailure(user.id, meta);
        throw new AppError('invalid_otp', 'That code is not right');
      }
      await db
        .update(staffTwoFactor)
        .set({ enabledAt: new Date(), lastStep: step })
        .where(eq(staffTwoFactor.userId, user.id));
      const backupCodes = await newBackupSet(user.id);
      await redis.del(failKey(user.id));
      await startSession(user.id, sessionId);
      await redis.set(stepUpKey(sessionId), '1', 'EX', ADMIN.stepUpMinutes * 60);
      await d.audit('two_factor_enable', { actorUserId: user.id, ...meta });
      await d.audit('admin_session_start', { actorUserId: user.id, ...meta });
      return { backupCodes };
    },

    async startSession(user: UserRow, sessionId: string, code: string, meta: AuditContext) {
      const { method } = await checkCode(user, code, meta);
      await startSession(user.id, sessionId);
      // Entering a code also counts as a fresh one for sensitive actions.
      await redis.set(stepUpKey(sessionId), '1', 'EX', ADMIN.stepUpMinutes * 60);
      await d.audit('admin_session_start', {
        actorUserId: user.id,
        metadata: { method },
        ...meta,
      });
    },

    async endSession(sessionId: string) {
      await redis.del(sessionKey(sessionId), stepUpKey(sessionId));
    },

    async stepUp(user: UserRow, sessionId: string, code: string, meta: AuditContext) {
      await checkCode(user, code, meta);
      await redis.set(stepUpKey(sessionId), '1', 'EX', ADMIN.stepUpMinutes * 60);
      const until = await stepUpUntil(sessionId);
      return { stepUpUntil: until ? new Date(until).toISOString() : null };
    },

    async regenerateBackupCodes(user: UserRow, meta: AuditContext) {
      const backupCodes = await newBackupSet(user.id);
      await d.audit('backup_codes_regenerate', { actorUserId: user.id, ...meta });
      return { backupCodes };
    },

    /** Every current staff member (fixed owners first). */
    async list(): Promise<StaffDto[]> {
      const owners = config.OWNER_EMAILS.length
        ? await db.query.users.findMany({ where: inArray(users.email, config.OWNER_EMAILS) })
        : [];
      const granted = await db
        .select({ r: staffRoles, u: users })
        .from(staffRoles)
        .innerJoin(users, eq(users.id, staffRoles.userId))
        .where(isNull(staffRoles.revokedAt));
      const ids = [...owners.map((o) => o.id), ...granted.map((g) => g.u.id)];
      const tfs = ids.length
        ? await db.query.staffTwoFactor.findMany({ where: inArray(staffTwoFactor.userId, ids) })
        : [];
      const on = new Set(tfs.filter((t) => t.enabledAt).map((t) => t.userId));
      const out: StaffDto[] = owners
        .filter((o) => fixedOwner(o) && !o.suspendedAt)
        .map((o) => ({
          userId: o.id,
          name: o.name,
          emailMasked: maskEmail(o.email),
          role: 'owner',
          fixed: true,
          twoFactorEnabled: on.has(o.id),
          grantedAt: null,
        }));
      for (const g of granted) {
        if (out.some((o) => o.userId === g.u.id)) continue;
        out.push({
          userId: g.u.id,
          name: g.u.name,
          emailMasked: realEmail(g.u) ? maskEmail(g.u.email) : '',
          role: g.r.role,
          fixed: false,
          twoFactorEnabled: on.has(g.u.id),
          grantedAt: g.r.grantedAt.toISOString(),
        });
      }
      return out;
    },

    /** Staff who hold a permission, for alerts. */
    async withPermission(permission: StaffPermission): Promise<UserRow[]> {
      const list = await this.list();
      const ids = list.filter((s) => staffCan(s.role, permission)).map((s) => s.userId);
      if (!ids.length) return [];
      return db.query.users.findMany({
        where: and(inArray(users.id, ids), isNull(users.suspendedAt)),
      });
    },

    async grant(actor: UserRow, email: string, role: StaffRole, meta: AuditContext) {
      const target = await db.query.users.findFirst({
        where: eq(users.email, email.toLowerCase()),
      });
      if (!target || !realEmail(target) || target.suspendedAt) throw notFound();
      if (target.id === actor.id)
        throw new AppError('forbidden', 'You cannot change your own role');
      if (fixedOwner(target)) throw new AppError('conflict', 'This owner is set on the server');
      await db
        .insert(staffRoles)
        .values({ userId: target.id, role, grantedBy: actor.id })
        .onConflictDoUpdate({
          target: staffRoles.userId,
          set: { role, grantedBy: actor.id, grantedAt: new Date(), revokedAt: null },
        });
      await d.audit('staff_role_grant', {
        actorUserId: actor.id,
        targetType: 'user',
        targetId: target.id,
        metadata: { role },
        ...meta,
      });
      return (await this.list()).find((s) => s.userId === target.id)!;
    },

    async revoke(actor: UserRow, userId: string, meta: AuditContext) {
      if (userId === actor.id) throw new AppError('forbidden', 'You cannot remove yourself');
      const row = await db.query.staffRoles.findFirst({
        where: and(eq(staffRoles.userId, userId), isNull(staffRoles.revokedAt)),
      });
      if (!row) {
        const u = await db.query.users.findFirst({ where: eq(users.id, userId) });
        if (u && fixedOwner(u)) throw new AppError('conflict', 'This owner is set on the server');
        throw notFound();
      }
      if (row.role === 'owner') {
        const owners = (await this.list()).filter((s) => s.role === 'owner');
        if (owners.length <= 1) throw new AppError('last_admin', 'There must always be an owner');
      }
      await db
        .update(staffRoles)
        .set({ revokedAt: new Date() })
        .where(eq(staffRoles.userId, userId));
      // Their 2FA stays (re-granting doesn't need a new setup); their admin sessions end on
      // the next request because the role check fails first.
      await d.audit('staff_role_revoke', {
        actorUserId: actor.id,
        targetType: 'user',
        targetId: userId,
        metadata: { role: row.role },
        ...meta,
      });
    },
  };
}
export type StaffService = ReturnType<typeof createStaffService>;
