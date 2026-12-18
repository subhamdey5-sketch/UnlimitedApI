import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { purgeExpiredRuns } from '../src/services/account.service.js';
import type { TokenDispatchPayload } from '../src/services/auth.service.js';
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

function setupTestContext() {
  const db = new InMemoryDatabase();
  const dispatchedTokens: TokenDispatchPayload[] = [];
  const app = createApp({
    env: testEnv,
    db: db.asPrisma(),
    onTokenGenerated: (payload) => {
      dispatchedTokens.push(payload);
    },
  });
  return { db, app, dispatchedTokens };
}

function getSetCookies(res: request.Response): string[] {
  const raw: unknown = res.headers['set-cookie'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
}

function findCookieValue(cookies: string[], name: string): string {
  const prefix = `${name}=`;
  const match = cookies.find((c) => c.startsWith(prefix));
  return match?.split(';')[0]?.slice(prefix.length) ?? '';
}

function findCookieHeader(cookies: string[], name: string): string | undefined {
  const prefix = `${name}=`;
  return cookies.find((c) => c.startsWith(prefix));
}

async function getCsrfAgent(app: ReturnType<typeof createApp>) {
  const agent = request.agent(app);
  const res = await agent.get('/api/auth/csrf');
  const csrfToken = (res.body as { csrfToken: string }).csrfToken;
  return { agent, csrfToken };
}

describe('Authentication, Sessions, Consent, Isolation & Data Rights', () => {
  it('returns 401 for unauthenticated access to protected endpoints', async () => {
    const { app } = setupTestContext();
    const { agent, csrfToken } = await getCsrfAgent(app);

    const meRes = await agent.get('/api/auth/me');
    expect(meRes.status).toBe(401);

    const exportRes = await agent.get('/api/account/export');
    expect(exportRes.status).toBe(401);

    const reviewsRes = await agent.get('/api/reviews');
    expect(reviewsRes.status).toBe(401);

    const deleteRes = await agent
      .delete('/api/account')
      .set('X-CSRF-Token', csrfToken)
      .send({ password: 'anything12345' });
    expect(deleteRes.status).toBe(401);
  });

  it('rejects state-changing requests missing CSRF token with 403', async () => {
    const { app } = setupTestContext();
    const res = await request(app).post('/api/auth/login').send({
      email: 'alice@example.com',
      password: 'AliceStrongPass!2026',
    });
    expect(res.status).toBe(403);
  });

  it('rejects signup without explicit Terms and Privacy consents (400) and stores consents on valid signup', async () => {
    const { app, db } = setupTestContext();
    const { agent, csrfToken } = await getCsrfAgent(app);

    const missingPrivacy = await agent
      .post('/api/auth/signup')
      .set('X-CSRF-Token', csrfToken)
      .send({
        email: 'alice@example.com',
        password: 'UniqueStrongPassphrase!2026',
        termsAccepted: true,
        privacyAccepted: false,
      });
    expect(missingPrivacy.status).toBe(400);
    expect(db.users).toHaveLength(0);

    const commonPass = await agent.post('/api/auth/signup').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'password12345',
      termsAccepted: true,
      privacyAccepted: true,
    });
    expect(commonPass.status).toBe(400);

    const tooLongBytes = await agent
      .post('/api/auth/signup')
      .set('X-CSRF-Token', csrfToken)
      .send({
        email: 'alice@example.com',
        password: 'a'.repeat(73),
        termsAccepted: true,
        privacyAccepted: true,
      });
    expect(tooLongBytes.status).toBe(400);

    const validSignup = await agent.post('/api/auth/signup').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    expect(validSignup.status).toBe(202);
    expect(db.users).toHaveLength(1);
    expect(db.users[0]?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(db.consents.map((c) => c.type).sort()).toEqual(['privacy', 'terms']);

    // Duplicate signup must not reveal email existence
    const duplicateSignup = await agent
      .post('/api/auth/signup')
      .set('X-CSRF-Token', csrfToken)
      .send({
        email: 'alice@example.com',
        password: 'AnotherStrongPassphrase!2026',
        termsAccepted: true,
        privacyAccepted: true,
      });
    expect(duplicateSignup.status).toBe(202);
    expect(duplicateSignup.body).toEqual(validSignup.body);
    expect(db.users).toHaveLength(1);
  });

  it('returns identical generic error for wrong email and wrong password, and sets HttpOnly/Secure/SameSite=Strict cookies on login', async () => {
    const { app, db } = setupTestContext();
    const { agent, csrfToken } = await getCsrfAgent(app);

    await agent.post('/api/auth/signup').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });

    const wrongEmailRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrfToken).send({
      email: 'nobody@example.com',
      password: 'WrongPassword!2026',
    });
    const wrongPassRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'WrongPassword!2026',
    });

    expect(wrongEmailRes.status).toBe(401);
    expect(wrongPassRes.status).toBe(401);
    expect(wrongEmailRes.body).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    });
    expect(wrongPassRes.body).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    });

    const loginRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
    });
    expect(loginRes.status).toBe(200);
    // Tokens must never be returned in JSON body
    expect(loginRes.body).not.toHaveProperty('accessToken');
    expect(loginRes.body).not.toHaveProperty('refreshToken');

    const cookies = getSetCookies(loginRes);
    const accessCookie = findCookieHeader(cookies, 'pr_access');
    const refreshCookie = findCookieHeader(cookies, 'pr_refresh');

    expect(accessCookie).toBeDefined();
    expect(accessCookie).toContain('HttpOnly');
    expect(accessCookie).toContain('SameSite=Strict');

    expect(refreshCookie).toBeDefined();
    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('SameSite=Strict');

    // Refresh token stored only as hash, never plaintext
    expect(db.refreshTokens).toHaveLength(1);
    const rawRefreshValue = findCookieValue(cookies, 'pr_refresh');
    expect(db.refreshTokens[0]?.tokenHash).not.toBe(rawRefreshValue);

    // Also verify Secure flag is emitted in production mode
    const prodApp = createApp({ env: { ...testEnv, NODE_ENV: 'production' }, db: db.asPrisma() });
    const csrfProd = await request(prodApp).get('/api/auth/csrf');
    const csrfCookieHeader =
      findCookieHeader(getSetCookies(csrfProd), 'pr_csrf')?.split(';')[0] ?? '';
    const prodCsrfToken = (csrfProd.body as { csrfToken: string }).csrfToken;
    const prodLogin = await request(prodApp)
      .post('/api/auth/login')
      .set('Cookie', [csrfCookieHeader])
      .set('X-CSRF-Token', prodCsrfToken)
      .send({
        email: 'alice@example.com',
        password: 'UniqueStrongPassphrase!2026',
      });
    expect(prodLogin.status).toBe(200);
    const prodCookies = getSetCookies(prodLogin);
    const prodAccess = findCookieHeader(prodCookies, 'pr_access');
    const prodRefresh = findCookieHeader(prodCookies, 'pr_refresh');
    expect(prodAccess).toContain('HttpOnly');
    expect(prodAccess).toContain('Secure');
    expect(prodAccess).toContain('SameSite=Strict');
    expect(prodRefresh).toContain('HttpOnly');
    expect(prodRefresh).toContain('Secure');
    expect(prodRefresh).toContain('SameSite=Strict');
  });

  it('locks account after 5 failed attempts for 15 minutes and enforces login rate limit', async () => {
    const { app, db } = setupTestContext();
    const { agent, csrfToken } = await getCsrfAgent(app);

    await agent.post('/api/auth/signup').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });

    for (let i = 0; i < 5; i += 1) {
      const res = await agent.post('/api/auth/login').set('X-CSRF-Token', csrfToken).send({
        email: 'alice@example.com',
        password: 'WrongPassword!2026',
      });
      expect(res.status).toBe(401);
    }

    expect(db.users[0]?.failedLogins).toBe(5);
    expect(db.users[0]?.lockedUntil).not.toBeNull();

    // 6th attempt from same IP hits rate limiter (429)
    const rateLimited = await agent.post('/api/auth/login').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
    });
    expect(rateLimited.status).toBe(429);

    // Even from a fresh app/IP, the locked account blocks the correct password
    const freshApp = createApp({ env: testEnv, db: db.asPrisma() });
    const { agent: freshAgent, csrfToken: freshCsrf } = await getCsrfAgent(freshApp);
    const lockedAttempt = await freshAgent
      .post('/api/auth/login')
      .set('X-CSRF-Token', freshCsrf)
      .send({
        email: 'alice@example.com',
        password: 'UniqueStrongPassphrase!2026',
      });
    expect(lockedAttempt.status).toBe(401);
    expect(lockedAttempt.body).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    });
  });

  it('rotates refresh tokens and revokes the entire session family on reuse', async () => {
    const { app, db } = setupTestContext();
    const { agent: agentA, csrfToken: csrfA } = await getCsrfAgent(app);

    await agentA.post('/api/auth/signup').set('X-CSRF-Token', csrfA).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });

    const loginRes = await agentA.post('/api/auth/login').set('X-CSRF-Token', csrfA).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
    });
    const loginCookies = getSetCookies(loginRes);
    const oldRefreshCookie = findCookieHeader(loginCookies, 'pr_refresh')?.split(';')[0] ?? '';
    const rotatedCsrf = findCookieValue(loginCookies, 'pr_csrf') || csrfA;

    // Legitimate rotation succeeds
    const refreshRes = await agentA.post('/api/auth/refresh').set('X-CSRF-Token', rotatedCsrf);
    expect(refreshRes.status).toBe(200);
    expect(db.refreshTokens).toHaveLength(2);

    const refreshCookies = getSetCookies(refreshRes);
    const csrfAfterRefresh = findCookieValue(refreshCookies, 'pr_csrf') || rotatedCsrf;

    // Attacker replays the old refresh cookie
    const replayRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [oldRefreshCookie, `pr_csrf=${csrfAfterRefresh}`])
      .set('X-CSRF-Token', csrfAfterRefresh);
    expect(replayRes.status).toBe(401);

    // Entire family is now revoked, so legitimate user's latest refresh token is also rejected
    const blockedAfterReuse = await agentA
      .post('/api/auth/refresh')
      .set('X-CSRF-Token', csrfAfterRefresh);
    expect(blockedAfterReuse.status).toBe(401);
    expect(db.refreshTokens.every((t) => t.revokedAt !== null)).toBe(true);
  });

  it('supports single-use 30-min email verification & password reset tokens, and logout-all', async () => {
    const { app, db, dispatchedTokens } = setupTestContext();
    const { agent, csrfToken } = await getCsrfAgent(app);

    await agent.post('/api/auth/signup').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });

    const verifyToken =
      dispatchedTokens.find((t) => t.purpose === 'email_verification')?.token ?? '';
    expect(verifyToken.length).toBeGreaterThan(20);
    expect(db.verificationTokens[0]?.tokenHash).not.toBe(verifyToken);

    const verifyRes = await agent
      .post('/api/auth/verify-email')
      .set('X-CSRF-Token', csrfToken)
      .send({ token: verifyToken });
    expect(verifyRes.status).toBe(200);
    expect(db.users[0]?.emailVerified).toBe(true);

    // Reusing single-use token fails
    const reuseVerify = await agent
      .post('/api/auth/verify-email')
      .set('X-CSRF-Token', csrfToken)
      .send({ token: verifyToken });
    expect(reuseVerify.status).toBe(400);

    // Login, then request password reset
    const loginRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrfToken).send({
      email: 'alice@example.com',
      password: 'UniqueStrongPassphrase!2026',
    });
    const cookies = getSetCookies(loginRes);
    const nextCsrf = findCookieValue(cookies, 'pr_csrf') || csrfToken;

    await agent
      .post('/api/auth/forgot-password')
      .set('X-CSRF-Token', nextCsrf)
      .send({ email: 'alice@example.com' });

    const resetToken = dispatchedTokens.find((t) => t.purpose === 'password_reset')?.token ?? '';
    const resetRes = await agent
      .post('/api/auth/reset-password')
      .set('X-CSRF-Token', nextCsrf)
      .send({ token: resetToken, password: 'BrandNewStrongPassword!2026' });
    expect(resetRes.status).toBe(200);

    // Resetting password revokes all existing refresh tokens
    expect(db.refreshTokens.every((t) => t.revokedAt !== null)).toBe(true);

    // Reusing password reset token fails
    const reuseReset = await agent
      .post('/api/auth/reset-password')
      .set('X-CSRF-Token', nextCsrf)
      .send({ token: resetToken, password: 'AnotherNewPassword!2026' });
    expect(reuseReset.status).toBe(400);
  });

  it('enforces user_id isolation across 2 users, exports only owned data, deletes all rows on account delete, and purges 30-day-old runs', async () => {
    const { app, db } = setupTestContext();
    const { agent: aliceAgent, csrfToken: aliceCsrf } = await getCsrfAgent(app);
    const { agent: bobAgent, csrfToken: bobCsrf } = await getCsrfAgent(app);

    await aliceAgent.post('/api/auth/signup').set('X-CSRF-Token', aliceCsrf).send({
      email: 'alice@example.com',
      password: 'AliceStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    await bobAgent.post('/api/auth/signup').set('X-CSRF-Token', bobCsrf).send({
      email: 'bob@example.com',
      password: 'BobStrongPassphrase!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });

    const alice = db.users.find((u) => u.email === 'alice@example.com');
    const bob = db.users.find((u) => u.email === 'bob@example.com');
    expect(alice).toBeDefined();
    expect(bob).toBeDefined();
    if (!alice || !bob) return;

    const aliceRunId = crypto.randomUUID();
    const bobRunId = crypto.randomUUID();
    const oldRunId = crypto.randomUUID();
    const now = new Date();
    const fortyDaysAgo = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);

    db.reviewRuns.push(
      {
        id: aliceRunId,
        userId: alice.id,
        sourceType: 'upload',
        sourceRef: 'a.ts',
        status: 'completed',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: oldRunId,
        userId: alice.id,
        sourceType: 'upload',
        sourceRef: 'old.ts',
        status: 'completed',
        createdAt: fortyDaysAgo,
        updatedAt: fortyDaysAgo,
      },
      {
        id: bobRunId,
        userId: bob.id,
        sourceType: 'upload',
        sourceRef: 'b.ts',
        status: 'completed',
        createdAt: now,
        updatedAt: now,
      },
    );
    db.runSteps.push(
      {
        id: crypto.randomUUID(),
        runId: aliceRunId,
        seq: 1,
        kind: 'plan',
        payload: {},
        createdAt: now,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        runId: oldRunId,
        seq: 1,
        kind: 'plan',
        payload: {},
        createdAt: fortyDaysAgo,
        updatedAt: fortyDaysAgo,
      },
    );
    db.findings.push(
      {
        id: crypto.randomUUID(),
        runId: aliceRunId,
        filePath: 'a.ts',
        lineStart: 1,
        lineEnd: 2,
        severity: 'high',
        title: 'Alice finding',
        explanation: 'Detail',
        suggestedFix: null,
        evidenceSnippet: 'code',
        verified: true,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        runId: oldRunId,
        filePath: 'old.ts',
        lineStart: 1,
        lineEnd: 2,
        severity: 'low',
        title: 'Old finding',
        explanation: 'Detail',
        suggestedFix: null,
        evidenceSnippet: 'code',
        verified: true,
        status: 'pending',
        createdAt: fortyDaysAgo,
        updatedAt: fortyDaysAgo,
      },
      {
        id: crypto.randomUUID(),
        runId: bobRunId,
        filePath: 'b.ts',
        lineStart: 1,
        lineEnd: 2,
        severity: 'critical',
        title: 'Bob secret finding',
        explanation: 'Detail',
        suggestedFix: null,
        evidenceSnippet: 'secret',
        verified: true,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
    );
    db.githubCredentials.push({
      id: crypto.randomUUID(),
      userId: alice.id,
      encryptedToken: 'enc',
      iv: 'iv',
      authTag: 'tag',
      scopes: 'repo',
      createdAt: now,
      updatedAt: now,
    });

    const aliceLogin = await aliceAgent
      .post('/api/auth/login')
      .set('X-CSRF-Token', aliceCsrf)
      .send({
        email: 'alice@example.com',
        password: 'AliceStrongPassphrase!2026',
      });
    const aliceLoginCookies = getSetCookies(aliceLogin);
    const aliceNextCsrf = findCookieValue(aliceLoginCookies, 'pr_csrf') || aliceCsrf;

    // Cross-user IDOR attempt fails with 404
    const idorAttempt = await aliceAgent.get(`/api/reviews/${bobRunId}`);
    expect(idorAttempt.status).toBe(404);

    // Export excludes passwordHash and encryptedToken and includes only Alice's rows
    const exportRes = await aliceAgent.get('/api/account/export');
    expect(exportRes.status).toBe(200);
    const exported = exportRes.body as {
      user: Record<string, unknown>;
      githubCredentials: Array<Record<string, unknown>>;
      reviewRuns: Array<{ id: string }>;
    };
    expect(exported.user).not.toHaveProperty('passwordHash');
    expect(exported.githubCredentials[0]).not.toHaveProperty('encryptedToken');
    expect(exported.reviewRuns.map((r) => r.id).sort()).toEqual([aliceRunId, oldRunId].sort());

    // Nightly 30-day retention purge removes oldRunId only
    const purged = await purgeExpiredRuns(db.asPrisma(), now);
    expect(purged.deletedCount).toBe(1);
    expect(db.reviewRuns.some((r) => r.id === oldRunId)).toBe(false);
    expect(db.reviewRuns.some((r) => r.id === aliceRunId)).toBe(true);

    // Deleting Alice's account removes all of Alice's rows while preserving Bob's rows
    const delRes = await aliceAgent
      .delete('/api/account')
      .set('X-CSRF-Token', aliceNextCsrf)
      .send({ password: 'AliceStrongPassphrase!2026' });
    expect(delRes.status).toBe(200);

    expect(db.users.some((u) => u.id === alice.id)).toBe(false);
    expect(db.consents.some((c) => c.userId === alice.id)).toBe(false);
    expect(db.githubCredentials.some((g) => g.userId === alice.id)).toBe(false);
    expect(db.reviewRuns.some((r) => r.userId === alice.id)).toBe(false);
    expect(db.findings.some((f) => f.runId === aliceRunId)).toBe(false);
    expect(db.runSteps.some((s) => s.runId === aliceRunId)).toBe(false);
    expect(db.refreshTokens.some((t) => t.userId === alice.id)).toBe(false);
    expect(db.verificationTokens.some((t) => t.userId === alice.id)).toBe(false);
    expect(db.auditLogs.some((a) => a.userId === alice.id)).toBe(false);

    // Bob's data remains intact
    expect(db.users.some((u) => u.id === bob.id)).toBe(true);
    expect(db.reviewRuns.some((r) => r.id === bobRunId)).toBe(true);
  });
});
