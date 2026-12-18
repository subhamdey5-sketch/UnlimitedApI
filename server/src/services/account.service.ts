import type { AppEnv } from '../config/env.js';
import { hmacSha256 } from '../lib/crypto.js';
import { verifyPasswordConstantTime } from '../lib/password.js';
import type { DbClient } from '../lib/prisma.js';
import { HttpError } from '../middleware/error.middleware.js';
import { recordAuditLog } from './audit.service.js';

export const COOKIES_VERSION = '2026-12-18';
export const RUN_RETENTION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class AccountService {
  private readonly db: DbClient;
  private readonly env: AppEnv;

  constructor(db: DbClient, env: AppEnv) {
    this.db = db;
    this.env = env;
  }

  async recordEssentialCookieAcknowledgement(
    userId: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<void> {
    const ipHash = hmacSha256(ipAddress, this.env.TOKEN_HASH_SECRET);
    await this.db.$transaction(async (tx) => {
      await tx.consent.create({
        data: {
          userId,
          type: 'cookies_essential',
          version: COOKIES_VERSION,
          ipHash,
          userAgent: userAgent.slice(0, 512),
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'cookie_consent_acknowledged',
        },
      });
    });
  }

  /**
   * Exports all data belonging to userId, strictly excluding passwordHash and encrypted PAT secrets.
   */
  async exportUserData(userId: string): Promise<Record<string, unknown>> {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) {
      throw new HttpError(404, 'User not found');
    }

    const [consents, githubCredentials, reviewRuns, ctoSessions, auditLogs] = await Promise.all([
      this.db.consent.findMany({
        where: { userId },
        select: {
          id: true,
          type: true,
          version: true,
          grantedAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.db.githubCredential.findMany({
        where: { userId },
        select: {
          id: true,
          scopes: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.db.reviewRun.findMany({
        where: { userId },
        include: {
          runSteps: { orderBy: { seq: 'asc' } },
          findings: { orderBy: { createdAt: 'asc' } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.db.ctoSession.findMany({
        where: { userId },
        include: {
          messages: { orderBy: { seq: 'asc' } },
          workstreams: { orderBy: { category: 'asc' } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.db.auditLog.findMany({
        where: { userId },
        select: {
          id: true,
          action: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    await recordAuditLog(this.db, userId, 'account_exported');

    return {
      exportedAt: new Date().toISOString(),
      user,
      consents,
      githubCredentials,
      reviewRuns,
      ctoSessions,
      auditLogs,
    };
  }

  /**
   * Permanently deletes the user and all owned records after verifying current password.
   */
  async deleteAccount(userId: string, password: string): Promise<void> {
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new HttpError(404, 'User not found');
    }

    const valid = await verifyPasswordConstantTime(password, user.passwordHash);
    if (!valid) {
      throw new HttpError(401, 'Invalid password');
    }

    // Explicit user_id scoped cleanup inside transaction (also backed by FK onDelete: Cascade).
    await this.db.$transaction(async (tx) => {
      const runs = await tx.reviewRun.findMany({
        where: { userId },
        select: { id: true },
      });
      const runIds = runs.map((r) => r.id);

      if (runIds.length > 0) {
        await tx.finding.deleteMany({ where: { runId: { in: runIds } } });
        await tx.runStep.deleteMany({ where: { runId: { in: runIds } } });
      }
      await tx.reviewRun.deleteMany({ where: { userId } });

      const ctoSessions = await tx.ctoSession.findMany({
        where: { userId },
        select: { id: true },
      });
      const ctoSessionIds = ctoSessions.map((s) => s.id);
      if (ctoSessionIds.length > 0) {
        await tx.ctoWorkstream.deleteMany({ where: { sessionId: { in: ctoSessionIds } } });
        await tx.ctoMessage.deleteMany({ where: { sessionId: { in: ctoSessionIds } } });
      }
      await tx.ctoSession.deleteMany({ where: { userId } });

      await tx.githubCredential.deleteMany({ where: { userId } });
      await tx.consent.deleteMany({ where: { userId } });
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.verificationToken.deleteMany({ where: { userId } });
      await tx.auditLog.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });
  }
}

/**
 * Deletes review_runs and cto_sessions older than 30 days (cascading child rows).
 */
export async function purgeExpiredRuns(
  db: DbClient,
  now: Date = new Date(),
): Promise<{ deletedCount: number }> {
  const cutoff = new Date(now.getTime() - RUN_RETENTION_DAYS * MS_PER_DAY);
  const [expiredRuns, expiredSessions] = await Promise.all([
    db.reviewRun.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
    }),
    db.ctoSession.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
    }),
  ]);
  const expiredIds = expiredRuns.map((r) => r.id);
  const expiredSessionIds = expiredSessions.map((s) => s.id);

  if (expiredIds.length === 0 && expiredSessionIds.length === 0) {
    return { deletedCount: 0 };
  }

  await db.$transaction(async (tx) => {
    if (expiredIds.length > 0) {
      await tx.finding.deleteMany({ where: { runId: { in: expiredIds } } });
      await tx.runStep.deleteMany({ where: { runId: { in: expiredIds } } });
      await tx.reviewRun.deleteMany({ where: { id: { in: expiredIds } } });
    }
    if (expiredSessionIds.length > 0) {
      await tx.ctoWorkstream.deleteMany({ where: { sessionId: { in: expiredSessionIds } } });
      await tx.ctoMessage.deleteMany({ where: { sessionId: { in: expiredSessionIds } } });
      await tx.ctoSession.deleteMany({ where: { id: { in: expiredSessionIds } } });
    }
  });

  return { deletedCount: expiredIds.length + expiredSessionIds.length };
}
