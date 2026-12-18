import crypto from 'node:crypto';
import { BaseLlm, type BaseLlmConnection, type LlmRequest, type LlmResponse } from '@google/adk';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type {
  GitHubPostReviewResult,
  GitHubPrClient,
  GitHubReviewCommentInput,
  ParsedPrUrl,
} from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { decryptSecret } from '../src/lib/crypto.js';
import { DailyGeminiQuota } from '../src/lib/quota.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'test-gemini-key-secret',
  JWT_SECRET: 'jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOKEN_HASH_SECRET: 'token-hash-secret-at-least-32-chars-long',
  DAILY_GEMINI_CALL_CAP: '500',
});

class NoopStubLlm extends BaseLlm {
  constructor() {
    super({ model: 'gemini-2.5-flash' });
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async *generateContentAsync(_req: LlmRequest): AsyncGenerator<LlmResponse, void> {
    yield {
      content: {
        role: 'model',
        parts: [{ text: 'Reviewed.' }],
      },
    };
  }

  connect(_req: LlmRequest): Promise<BaseLlmConnection> {
    return Promise.reject(new Error('unused'));
  }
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

async function signupAndLogin(app: ReturnType<typeof createApp>, email: string) {
  const agent = request.agent(app);
  const csrfRes = await agent.get('/api/auth/csrf');
  const csrf1 = (csrfRes.body as { csrfToken: string }).csrfToken;

  await agent.post('/api/auth/signup').set('X-CSRF-Token', csrf1).send({
    email,
    password: 'StrongPassphrase!2026',
    termsAccepted: true,
    privacyAccepted: true,
  });

  const loginRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrf1).send({
    email,
    password: 'StrongPassphrase!2026',
  });
  const csrf = findCookieValue(getSetCookies(loginRes), 'pr_csrf') || csrf1;
  return { agent, csrf };
}

describe('API Endpoints, Conventions, Encryption, Pagination, Posting & Quotas', () => {
  it('validates GitHub token scopes, encrypts with AES-256-GCM, never returns plaintext, and enforces auth', async () => {
    const db = new InMemoryDatabase();
    const mockGitHub: GitHubPrClient = {
      fetchPullRequest: () => Promise.reject(new Error('unused')),
      validateTokenScopes: (token) => {
        if (token.includes('insufficient')) {
          return Promise.resolve({ valid: true, scopes: ['read:user'] });
        }
        return Promise.resolve({ valid: true, scopes: ['repo', 'read:user'] });
      },
    };
    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      githubClient: mockGitHub,
      model: new NoopStubLlm(),
    });

    const unauthCsrf = await request(app).get('/api/auth/csrf');
    const unauthToken = (unauthCsrf.body as { csrfToken: string }).csrfToken;
    const unauthCookie =
      getSetCookies(unauthCsrf)
        .find((c) => c.startsWith('pr_csrf='))
        ?.split(';')[0] ?? '';
    const unauthPost = await request(app)
      .post('/api/github/token')
      .set('Cookie', [unauthCookie])
      .set('X-CSRF-Token', unauthToken)
      .send({ token: 'ghp_1234567890abcdef' });
    expect(unauthPost.status).toBe(401);
    expect((unauthPost.body as { error: { code: string } }).error.code).toBe('UNAUTHORIZED');

    const { agent, csrf } = await signupAndLogin(app, 'alice@example.com');

    // Insufficient scopes rejected
    const badScopeRes = await agent
      .post('/api/github/token')
      .set('X-CSRF-Token', csrf)
      .send({ token: 'ghp_insufficient_scope_token_123' });
    expect(badScopeRes.status).toBe(400);
    expect((badScopeRes.body as { error: { code: string } }).error.code).toBe(
      'INSUFFICIENT_GITHUB_SCOPES',
    );

    // Valid token encrypted at rest, never returned
    const rawPat = 'ghp_ValidRepoScopeToken1234567890';
    const saveRes = await agent
      .post('/api/github/token')
      .set('X-CSRF-Token', csrf)
      .send({ token: rawPat });
    expect(saveRes.status).toBe(201);
    expect(JSON.stringify(saveRes.body)).not.toContain(rawPat);
    expect(saveRes.body).toMatchObject({
      credential: { scopes: 'repo,read:user' },
    });

    const stored = db.githubCredentials[0];
    expect(stored).toBeDefined();
    if (!stored) return;
    expect(stored.encryptedToken).not.toBe(rawPat);
    expect(
      decryptSecret(
        { encryptedToken: stored.encryptedToken, iv: stored.iv, authTag: stored.authTag },
        testEnv.ENCRYPTION_KEY,
        stored.userId,
      ),
    ).toBe(rawPat);
    expect(db.auditLogs.some((a) => a.action === 'github_token_saved')).toBe(true);
  });

  it('enforces upload limits (10 files, 200KB each, allowlist extensions) and cursor pagination', async () => {
    const db = new InMemoryDatabase();
    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      model: new NoopStubLlm(),
    });
    const { agent, csrf } = await signupAndLogin(app, 'alice@example.com');

    // > 10 files rejected
    const elevenFiles = Array.from({ length: 11 }, (_, i) => ({
      path: `src/file${String(i)}.ts`,
      content: 'export const x = 1;',
    }));
    const tooManyRes = await agent.post('/api/runs').set('X-CSRF-Token', csrf).send({
      sourceType: 'upload',
      files: elevenFiles,
    });
    expect(tooManyRes.status).toBe(400);
    expect((tooManyRes.body as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

    // > 200KB single file rejected
    const tooBigRes = await agent
      .post('/api/runs')
      .set('X-CSRF-Token', csrf)
      .send({
        sourceType: 'upload',
        files: [{ path: 'src/big.ts', content: 'a'.repeat(200 * 1024 + 1) }],
      });
    expect(tooBigRes.status).toBe(400);

    // Disallowed extension rejected
    const badExtRes = await agent
      .post('/api/runs')
      .set('X-CSRF-Token', csrf)
      .send({
        sourceType: 'upload',
        files: [{ path: 'malware.exe', content: 'MZ...' }],
      });
    expect(badExtRes.status).toBe(400);

    // Create 3 valid runs with distinct timestamps for deterministic cursor pagination
    const userId = db.users[0]?.id ?? '';
    const baseTime = Date.now();
    for (let i = 0; i < 3; i += 1) {
      db.reviewRuns.push({
        id: crypto.randomUUID(),
        userId,
        sourceType: 'upload',
        sourceRef: `upload:${String(i)}`,
        status: 'completed',
        createdAt: new Date(baseTime + i * 1000),
        updatedAt: new Date(baseTime + i * 1000),
      });
    }

    const page1 = await agent.get('/api/runs?limit=2');
    expect(page1.status).toBe(200);
    const p1Body = page1.body as { runs: Array<{ id: string }>; nextCursor: string | null };
    expect(p1Body.runs).toHaveLength(2);
    expect(p1Body.nextCursor).toBe(p1Body.runs[1]?.id);

    const page2 = await agent.get(`/api/runs?limit=2&cursor=${p1Body.nextCursor ?? ''}`);
    expect(page2.status).toBe(200);
    const p2Body = page2.body as { runs: Array<{ id: string }>; nextCursor: string | null };
    expect(p2Body.runs).toHaveLength(1);
    expect(p2Body.nextCursor).toBeNull();
  });

  it('enforces ownership (404), approves/rejects findings, requires confirmation, posts ONLY approved+verified findings idempotently, and logs audit', async () => {
    const db = new InMemoryDatabase();
    const postedCalls: Array<{ pr: ParsedPrUrl; comments: GitHubReviewCommentInput[] }> = [];

    const mockGitHub: GitHubPrClient = {
      fetchPullRequest: () => Promise.reject(new Error('unused')),
      validateTokenScopes: () => Promise.resolve({ valid: true, scopes: ['repo'] }),
      postPrReviewComments: (
        pr: ParsedPrUrl,
        _token: string,
        comments: GitHubReviewCommentInput[],
      ): Promise<GitHubPostReviewResult> => {
        postedCalls.push({ pr, comments });
        return Promise.resolve({
          reviewId: 777,
          htmlUrl: `${pr.canonicalUrl}#pullrequestreview-777`,
        });
      },
    };

    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      githubClient: mockGitHub,
      model: new NoopStubLlm(),
    });

    const alice = await signupAndLogin(app, 'alice@example.com');
    const bob = await signupAndLogin(app, 'bob@example.com');

    await alice.agent
      .post('/api/github/token')
      .set('X-CSRF-Token', alice.csrf)
      .send({ token: 'ghp_AliceValidToken1234567890' });

    const aliceUser = db.users.find((u) => u.email === 'alice@example.com');
    expect(aliceUser).toBeDefined();
    if (!aliceUser) return;

    const runId = crypto.randomUUID();
    const verifiedFindingId = crypto.randomUUID();
    const unverifiedFindingId = crypto.randomUUID();
    const rejectedFindingId = crypto.randomUUID();
    const now = new Date();

    db.reviewRuns.push({
      id: runId,
      userId: aliceUser.id,
      sourceType: 'github_pr',
      sourceRef: 'https://github.com/octocat/hello-world/pull/15',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    });
    db.findings.push(
      {
        id: verifiedFindingId,
        runId,
        filePath: 'src/app.ts',
        lineStart: 10,
        lineEnd: 12,
        severity: 'high',
        title: 'Missing auth check',
        explanation: 'Endpoint omits auth middleware.',
        suggestedFix: 'Add requireAuth.',
        evidenceSnippet: 'app.get("/secret", handler)',
        verified: true,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: unverifiedFindingId,
        runId,
        filePath: 'src/app.ts',
        lineStart: 999,
        lineEnd: 1000,
        severity: 'low',
        title: '[FLAGGED: UNVERIFIED] Bad line',
        explanation: 'Out of bounds',
        suggestedFix: null,
        evidenceSnippet: '',
        verified: false,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: rejectedFindingId,
        runId,
        filePath: 'src/app.ts',
        lineStart: 2,
        lineEnd: 3,
        severity: 'info',
        title: 'Nitpick',
        explanation: 'Minor style note.',
        suggestedFix: null,
        evidenceSnippet: 'const x = 1;',
        verified: true,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
    );

    // Bob gets 404 on Alice's run, stream, finding, and post
    expect((await bob.agent.get(`/api/runs/${runId}`)).status).toBe(404);
    expect(
      (
        await bob.agent
          .patch(`/api/findings/${verifiedFindingId}`)
          .set('X-CSRF-Token', bob.csrf)
          .send({ status: 'approved' })
      ).status,
    ).toBe(404);
    expect(
      (
        await bob.agent
          .post(`/api/runs/${runId}/post`)
          .set('X-CSRF-Token', bob.csrf)
          .send({ confirm: true })
      ).status,
    ).toBe(404);

    // Alice cannot approve an unverified finding
    const approveUnverified = await alice.agent
      .patch(`/api/findings/${unverifiedFindingId}`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ status: 'approved' });
    expect(approveUnverified.status).toBe(400);
    expect((approveUnverified.body as { error: { code: string } }).error.code).toBe(
      'UNVERIFIED_FINDING',
    );

    // Alice approves verified finding & rejects nitpick
    const approveRes = await alice.agent
      .patch(`/api/findings/${verifiedFindingId}`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ status: 'approved' });
    expect(approveRes.status).toBe(200);

    const rejectRes = await alice.agent
      .patch(`/api/findings/${rejectedFindingId}`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ status: 'rejected' });
    expect(rejectRes.status).toBe(200);

    // Without confirm: true, returns exact preview and does NOT post to GitHub
    const previewRes = await alice.agent
      .post(`/api/runs/${runId}/post`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ confirm: false });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body).toMatchObject({
      confirmationRequired: true,
      count: 1,
      preview: [{ findingId: verifiedFindingId, filePath: 'src/app.ts' }],
    });
    expect(postedCalls).toHaveLength(0);

    // With confirm: true, posts ONLY the approved+verified finding
    const postRes = await alice.agent
      .post(`/api/runs/${runId}/post`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ confirm: true });
    expect(postRes.status).toBe(200);
    expect(postRes.body).toMatchObject({
      confirmationRequired: false,
      postedCount: 1,
      alreadyPosted: false,
      postedFindingIds: [verifiedFindingId],
    });
    expect(postedCalls).toHaveLength(1);
    expect(postedCalls[0]?.comments).toHaveLength(1);
    expect(postedCalls[0]?.comments[0]?.line).toBe(12);
    expect(db.auditLogs.some((a) => a.action === 'github_comments_posted')).toBe(true);

    // Re-posting is idempotent (never double-posts)
    const secondPost = await alice.agent
      .post(`/api/runs/${runId}/post`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ confirm: true });
    expect(secondPost.status).toBe(200);
    expect(secondPost.body).toMatchObject({
      postedCount: 0,
      alreadyPosted: true,
    });
    expect(postedCalls).toHaveLength(1);

    // Already-posted finding cannot be modified (409)
    const mutatePosted = await alice.agent
      .patch(`/api/findings/${verifiedFindingId}`)
      .set('X-CSRF-Token', alice.csrf)
      .send({ status: 'rejected' });
    expect(mutatePosted.status).toBe(409);
  });

  it('enforces 10 runs/hour per-user rate limit and global daily Gemini quota with 429 + Retry-After', async () => {
    const db = new InMemoryDatabase();
    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      model: new NoopStubLlm(),
    });
    const { agent, csrf } = await signupAndLogin(app, 'alice@example.com');

    for (let i = 0; i < 10; i += 1) {
      const res = await agent
        .post('/api/runs')
        .set('X-CSRF-Token', csrf)
        .send({
          sourceType: 'upload',
          files: [{ path: 'src/a.ts', content: 'export const a = 1;' }],
        });
      expect(res.status).toBe(201);
    }

    const eleventh = await agent
      .post('/api/runs')
      .set('X-CSRF-Token', csrf)
      .send({
        sourceType: 'upload',
        files: [{ path: 'src/a.ts', content: 'export const a = 1;' }],
      });
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers['retry-after']).toBeDefined();
    expect((eleventh.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

    // Global daily Gemini call cap
    const exhaustedQuota = new DailyGeminiQuota(2);
    exhaustedQuota.recordCalls(2);
    const quotaApp = createApp({
      env: testEnv,
      db: db.asPrisma(),
      dailyQuota: exhaustedQuota,
      model: new NoopStubLlm(),
    });
    const quotaUser = await signupAndLogin(quotaApp, 'bob@example.com');
    const blockedByQuota = await quotaUser.agent
      .post('/api/runs')
      .set('X-CSRF-Token', quotaUser.csrf)
      .send({
        sourceType: 'upload',
        files: [{ path: 'src/b.ts', content: 'export const b = 2;' }],
      });
    expect(blockedByQuota.status).toBe(429);
    expect(blockedByQuota.headers['retry-after']).toBeDefined();
    expect((blockedByQuota.body as { error: { code: string } }).error.code).toBe(
      'DAILY_GEMINI_QUOTA_EXCEEDED',
    );
  });
});
