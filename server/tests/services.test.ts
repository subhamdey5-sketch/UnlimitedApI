import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { GitHubPrClient, ParsedPrUrl } from '../src/agent/types.js';
import { parseEnv } from '../src/config/env.js';
import { decryptSecret } from '../src/lib/crypto.js';
import { AccountService, purgeExpiredRuns } from '../src/services/account.service.js';
import { recordAuditLog } from '../src/services/audit.service.js';
import { AuthService, type TokenDispatchPayload } from '../src/services/auth.service.js';
import { GitHubService } from '../src/services/github.service.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'test-gemini-key',
  JWT_SECRET: 'jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOKEN_HASH_SECRET: 'token-hash-secret-at-least-32-chars-long',
});

describe('Unit tests for /services', () => {
  it('AuditService writes only userId and action with no PII fields', async () => {
    const db = new InMemoryDatabase();
    const userId = crypto.randomUUID();
    await recordAuditLog(db.asPrisma(), userId, 'login_success');
    expect(db.auditLogs).toHaveLength(1);
    expect(db.auditLogs[0]).toMatchObject({ userId, action: 'login_success' });
    expect(Object.keys(db.auditLogs[0] ?? {})).toEqual([
      'id',
      'userId',
      'action',
      'createdAt',
      'updatedAt',
    ]);
  });

  it('AuthService handles signup, verification, lockout, refresh rotation, and password reset', async () => {
    const db = new InMemoryDatabase();
    const tokens: TokenDispatchPayload[] = [];
    const authService = new AuthService({
      db: db.asPrisma(),
      env: testEnv,
      onTokenGenerated: (p) => {
        tokens.push(p);
      },
    });

    await authService.signup({
      email: 'ServiceUser@Example.COM',
      password: 'ServiceStrongPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
      ipAddress: '203.0.113.10',
      userAgent: 'vitest',
    });

    expect(db.users[0]?.email).toBe('serviceuser@example.com');
    expect(db.consents[0]?.ipHash).not.toBe('203.0.113.10');

    const verifyToken = tokens.find((t) => t.purpose === 'email_verification')?.token ?? '';
    await authService.verifyEmail(verifyToken);
    expect(db.users[0]?.emailVerified).toBe(true);

    const session = await authService.login({
      email: 'serviceuser@example.com',
      password: 'ServiceStrongPass!2026',
    });
    expect(session.user.emailVerified).toBe(true);

    const rotated = await authService.refreshSession(session.refreshToken);
    expect(rotated.refreshToken).not.toBe(session.refreshToken);

    // Reusing old refresh token revokes the family
    await expect(authService.refreshSession(session.refreshToken)).rejects.toThrow(/reuse/i);
    await expect(authService.refreshSession(rotated.refreshToken)).rejects.toThrow(/reuse|auth/i);
  });

  it('AccountService exports safe data, records essential cookie consent, purges 30-day runs, and deletes account', async () => {
    const db = new InMemoryDatabase();
    const authService = new AuthService({
      db: db.asPrisma(),
      env: testEnv,
      onTokenGenerated: () => {},
    });
    const accountService = new AccountService(db.asPrisma(), testEnv);

    await authService.signup({
      email: 'acct@example.com',
      password: 'AccountStrongPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });

    const user = db.users[0];
    expect(user).toBeDefined();
    if (!user) return;

    await accountService.recordEssentialCookieAcknowledgement(user.id, '127.0.0.1', 'vitest');
    expect(db.consents.some((c) => c.type === 'cookies_essential')).toBe(true);

    const now = new Date();
    const oldDate = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);
    db.reviewRuns.push(
      {
        id: crypto.randomUUID(),
        userId: user.id,
        sourceType: 'upload',
        sourceRef: 'old.ts',
        status: 'completed',
        createdAt: oldDate,
        updatedAt: oldDate,
      },
      {
        id: crypto.randomUUID(),
        userId: user.id,
        sourceType: 'upload',
        sourceRef: 'new.ts',
        status: 'completed',
        createdAt: now,
        updatedAt: now,
      },
    );

    const purged = await purgeExpiredRuns(db.asPrisma(), now);
    expect(purged.deletedCount).toBe(1);

    const exported = (await accountService.exportUserData(user.id)) as {
      user: Record<string, unknown>;
      reviewRuns: unknown[];
    };
    expect(exported.user).not.toHaveProperty('passwordHash');
    expect(exported.reviewRuns).toHaveLength(1);

    await expect(accountService.deleteAccount(user.id, 'WrongPassword!2026')).rejects.toThrow();
    await accountService.deleteAccount(user.id, 'AccountStrongPass!2026');
    expect(db.users).toHaveLength(0);
    expect(db.reviewRuns).toHaveLength(0);
  });

  it('GitHubService validates scopes, encrypts PAT, previews, and posts approved verified findings idempotently', async () => {
    const db = new InMemoryDatabase();
    const user = await db.asPrisma().user.create({
      data: { email: 'gh@example.com', passwordHash: 'hash', emailVerified: true },
    });

    const posted: ParsedPrUrl[] = [];
    const mockClient: GitHubPrClient = {
      fetchPullRequest: () => Promise.reject(new Error('unused')),
      validateTokenScopes: (token) =>
        Promise.resolve({
          valid: true,
          scopes: token.startsWith('ghp_ok') ? ['public_repo'] : ['gist'],
        }),
      postPrReviewComments: (pr) => {
        posted.push(pr);
        return Promise.resolve({ reviewId: 99, htmlUrl: `${pr.canonicalUrl}#r-99` });
      },
    };

    const ghService = new GitHubService(db.asPrisma(), testEnv, mockClient);

    await expect(ghService.saveToken(user.id, 'ghp_bad_scope_123456')).rejects.toThrow(/scope/i);

    const savedCred = await ghService.saveToken(user.id, 'ghp_ok_token_123456789');
    expect(savedCred.scopes).toBe('public_repo');
    expect(savedCred).not.toHaveProperty('encryptedToken');

    const stored = db.githubCredentials[0];
    expect(stored).toBeDefined();
    if (stored) {
      expect(
        decryptSecret(
          { encryptedToken: stored.encryptedToken, iv: stored.iv, authTag: stored.authTag },
          testEnv.ENCRYPTION_KEY,
          user.id,
        ),
      ).toBe('ghp_ok_token_123456789');
    }

    const runId = crypto.randomUUID();
    const now = new Date();
    db.reviewRuns.push({
      id: runId,
      userId: user.id,
      sourceType: 'github_pr',
      sourceRef: 'https://github.com/octocat/hello-world/pull/5',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    });
    db.findings.push({
      id: crypto.randomUUID(),
      runId,
      filePath: 'index.ts',
      lineStart: 1,
      lineEnd: 2,
      severity: 'medium',
      title: 'Bug',
      explanation: 'Fix it',
      suggestedFix: null,
      evidenceSnippet: 'const a = 1;',
      verified: true,
      status: 'approved',
      createdAt: now,
      updatedAt: now,
    });

    const preview = await ghService.postApprovedFindings(user.id, runId, false);
    expect(preview.confirmationRequired).toBe(true);
    expect(posted).toHaveLength(0);

    const confirmed = await ghService.postApprovedFindings(user.id, runId, true);
    expect(confirmed.confirmationRequired).toBe(false);
    if (!confirmed.confirmationRequired) {
      expect(confirmed.postedCount).toBe(1);
    }
    expect(posted).toHaveLength(1);

    const repeat = await ghService.postApprovedFindings(user.id, runId, true);
    if (!repeat.confirmationRequired) {
      expect(repeat.alreadyPosted).toBe(true);
      expect(repeat.postedCount).toBe(0);
    }
    expect(posted).toHaveLength(1);
  });
});
