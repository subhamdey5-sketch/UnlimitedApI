import type { DbClient } from '../lib/prisma.js';

export type AuditAction =
  | 'account_signup'
  | 'email_verified'
  | 'login_success'
  | 'login_failed'
  | 'login_locked'
  | 'token_refreshed'
  | 'refresh_reuse_detected'
  | 'logout'
  | 'logout_all'
  | 'password_reset_requested'
  | 'password_reset_completed'
  | 'cookie_consent_acknowledged'
  | 'account_exported'
  | 'github_token_saved'
  | 'finding_approved'
  | 'finding_rejected'
  | 'github_comments_posted'
  | 'cto_session_created'
  | 'cto_workstream_pending'
  | 'cto_workstream_approved'
  | 'cto_workstream_rejected'
  | 'cto_workstream_done'
  | 'google_oauth_login'
  | 'google_oauth_signup';

/**
 * Records an audit log entry containing ONLY userId and action (no personal data).
 */
export async function recordAuditLog(
  db: DbClient,
  userId: string,
  action: AuditAction,
): Promise<void> {
  await db.auditLog.create({
    data: {
      userId,
      action,
    },
  });
}
