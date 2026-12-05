import type { Db } from '../db/client';
import { auditLogs } from '../db/schema';
import type { CryptoKit } from '../lib/crypto';
import { newId } from '../lib/ids';

export type AuditAction =
  | 'signup'
  | 'login'
  | 'login_failed'
  | 'lockout'
  | 'logout'
  | 'logout_all'
  | 'session_revoke'
  | 'password_reset'
  | 'password_change'
  | 'email_verified'
  | 'phone_verified'
  | 'email_change'
  | 'phone_change'
  | 'account_delete'
  | 'data_export'
  | 'user_suspend'
  | 'user_unsuspend'
  | 'content_remove'
  | 'legal_data_access'
  | 'group_create'
  | 'group_delete'
  | 'role_change'
  | 'member_remove'
  | 'member_leave'
  | 'member_join'
  | 'invite_create'
  | 'invite_revoke'
  | 'report_create'
  | 'report_dismiss'
  // Admin panel
  | 'two_factor_enable'
  | 'backup_codes_regenerate'
  | 'admin_session_start'
  | 'admin_session_end'
  | 'admin_code_failed'
  | 'admin_backup_code_used'
  | 'staff_role_grant'
  | 'staff_role_revoke'
  | 'report_view'
  | 'content_restore'
  | 'pii_reveal'
  | 'user_unlock'
  | 'user_sessions_revoke'
  | 'verification_resend'
  | 'case_create'
  | 'case_view'
  | 'case_update'
  | 'case_note'
  | 'case_reply'
  | 'case_link'
  | 'grievance_create'
  | 'grievance_message'
  | 'legal_request_create'
  | 'legal_request_update'
  | 'legal_reveal'
  | 'legal_export'
  | 'legal_hold_set'
  | 'legal_hold_release'
  | 'audit_export';

export interface AuditContext {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export function createAudit(db: Db, crypto: CryptoKit) {
  return async function audit(
    action: AuditAction,
    opts: {
      actorUserId?: string | null;
      targetType?: string;
      targetId?: string;
      metadata?: Record<string, unknown>;
    } & AuditContext,
  ) {
    await db.insert(auditLogs).values({
      id: newId(),
      action,
      actorUserId: opts.actorUserId ?? null,
      targetType: opts.targetType ?? null,
      targetId: opts.targetId ?? null,
      metadata: opts.metadata ?? {},
      ipHash: crypto.hashIp(opts.ip),
      userAgent: opts.userAgent?.slice(0, 300) ?? null,
      requestId: opts.requestId ?? null,
    });
  };
}
export type Audit = ReturnType<typeof createAudit>;
