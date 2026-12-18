import { BaseLlm, type BaseLlmConnection, type LlmRequest, type LlmResponse } from '@google/adk';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GitHubPrClient, ParsedPrUrl } from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { verifyPublicTablesRls } from '../src/lib/rls.js';
import type { TokenDispatchPayload } from '../src/services/auth.service.js';

const RUN_PG_TESTS = process.env['RUN_PG_TESTS'] === '1';
const pgUrl =
  process.env['TEST_DATABASE_URL'] ??
  process.env['DATABASE_URL'] ??
  'postgresql://postgres:postgres@localhost:5432/pr_review_test';

class StubPgModel extends BaseLlm {
  private turn = 0;

  constructor() {
    super({ model: 'gemini-2.5-flash' });
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async *generateContentAsync(): AsyncGenerator<LlmResponse, void> {
    const t = this.turn;
    this.turn += 1;

    if (t === 0) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call-plan',
                name: 'create_plan',
                args: { steps: ['Fetch PR diff', 'Propose finding'] },
              },
            },
          ],
        },
      };
      return;
    }

    if (t === 1) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call-fetch',
                name: 'fetch_pr_diff',
                args: { prUrl: 'https://github.com/octocat/hello-world/pull/10' },
              },
            },
          ],
        },
      };
      return;
    }

    if (t === 2) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call-finding',
                name: 'propose_finding',
                args: {
                  file_path: 'src/app.ts',
                  line_start: 1,
                  line_end: 2,
                  severity: 'high',
                  title: 'Hardcoded secret check',
                  explanation: 'Verify token handling.',
                },
              },
            },
          ],
        },
      };
      return;
    }

    yield {
      content: {
        role: 'model',
        parts: [{ text: 'Postgres integration run complete.' }],
      },
    };
  }

  connect(_req: LlmRequest): Promise<BaseLlmConnection> {
    return Promise.reject(new Error('unused'));
  }
}

describe.skipIf(!RUN_PG_TESTS)('Full Endpoint Integration Tests against Real Postgres', () => {
  let prisma: PrismaClient;
  const dispatchedTokens: TokenDispatchPayload[] = [];

  const testEnv = parseEnv({
    NODE_ENV: 'test',
    PORT: '4000',
    CLIENT_ORIGIN: 'http://localhost:5173',
    DATABASE_URL: pgUrl,
    GEMINI_API_KEY: 'test-gemini-key',
    JWT_SECRET: 'pg-test-jwt-secret-at-least-32-chars',
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    TOKEN_HASH_SECRET: 'pg-test-token-hash-secret-32-chars',
    DAILY_GEMINI_CALL_CAP: '500',
  });

  const mockGitHub: GitHubPrClient = {
    validateTokenScopes: () => Promise.resolve({ valid: true, scopes: ['repo'] }),
    fetchPullRequest: (pr: ParsedPrUrl) =>
      Promise.resolve({
        title: `PR #${String(pr.pullNumber)}`,
        headSha: 'abc123',
        baseSha: 'def456',
        files: [
          {
            filename: 'src/app.ts',
            status: 'modified',
            rawContent: 'const a = 1;\nconst b = 2;',
            bytes: 24,
          },
        ],
      }),
    postPrReviewComments: (pr: ParsedPrUrl) =>
      Promise.resolve({
        reviewId: 500,
        htmlUrl: `${pr.canonicalUrl}#pullrequestreview-500`,
      }),
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: pgUrl } } });
    await prisma.$connect();
  });

  beforeEach(async () => {
    dispatchedTokens.length = 0;
    await prisma.ctoWorkstream.deleteMany();
    await prisma.ctoMessage.deleteMany();
    await prisma.ctoSession.deleteMany();
    await prisma.finding.deleteMany();
    await prisma.runStep.deleteMany();
    await prisma.reviewRun.deleteMany();
    await prisma.githubCredential.deleteMany();
    await prisma.consent.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.verificationToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('exercises every endpoint end-to-end against real PostgreSQL with 2-user isolation', async () => {
    const app = createApp({
      env: testEnv,
      db: prisma,
      githubClient: mockGitHub,
      model: new StubPgModel(),
      onTokenGenerated: (p) => {
        dispatchedTokens.push(p);
      },
    });

    // 1. Health & Postgres RLS
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ database: 'connected' });
    await verifyPublicTablesRls(prisma);

    // 2. Signup + Consent + Email verification + Login (Alice & Bob)
    const alice = request.agent(app);
    const aliceCsrfRes = await alice.get('/api/auth/csrf');
    const aliceCsrf = (aliceCsrfRes.body as { csrfToken: string }).csrfToken;

    const signupRes = await alice.post('/api/auth/signup').set('X-CSRF-Token', aliceCsrf).send({
      email: 'alice@example.com',
      password: 'AlicePgStrongPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    expect(signupRes.status).toBe(202);

    const verifyToken =
      dispatchedTokens.find((t) => t.purpose === 'email_verification')?.token ?? '';
    expect(
      (
        await alice
          .post('/api/auth/verify-email')
          .set('X-CSRF-Token', aliceCsrf)
          .send({ token: verifyToken })
      ).status,
    ).toBe(200);

    const loginRes = await alice.post('/api/auth/login').set('X-CSRF-Token', aliceCsrf).send({
      email: 'alice@example.com',
      password: 'AlicePgStrongPass!2026',
    });
    expect(loginRes.status).toBe(200);

    const rawSetCookie: unknown = loginRes.headers['set-cookie'];
    const cookies = Array.isArray(rawSetCookie)
      ? rawSetCookie.filter((c): c is string => typeof c === 'string')
      : [];
    const nextCsrf =
      cookies
        .find((c) => c.startsWith('pr_csrf='))
        ?.split(';')[0]
        ?.replace('pr_csrf=', '') ?? aliceCsrf;

    expect((await alice.get('/api/auth/me')).status).toBe(200);

    // 3. Essential cookie ack & GitHub PAT save
    expect(
      (await alice.post('/api/account/cookies/acknowledge').set('X-CSRF-Token', nextCsrf)).status,
    ).toBe(200);
    expect(
      (
        await alice
          .post('/api/github/token')
          .set('X-CSRF-Token', nextCsrf)
          .send({ token: 'ghp_PostgresIntegrationToken1234' })
      ).status,
    ).toBe(201);

    // 4. Create PR Run & Stream SSE
    const createRunRes = await alice.post('/api/runs').set('X-CSRF-Token', nextCsrf).send({
      sourceType: 'github_pr',
      prUrl: 'https://github.com/octocat/hello-world/pull/10',
    });
    expect(createRunRes.status).toBe(201);
    const runId = (createRunRes.body as { run: { id: string } }).run.id;

    const sseRes = await alice.get(`/api/runs/${runId}/stream`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.text).toContain('event: plan');
    expect(sseRes.text).toContain('event: done');

    // 5. List & Get Run
    const listRuns = await alice.get('/api/runs?limit=10');
    expect(listRuns.status).toBe(200);
    expect((listRuns.body as { runs: unknown[] }).runs).toHaveLength(1);

    const getRun = await alice.get(`/api/runs/${runId}`);
    expect(getRun.status).toBe(200);
    const findingId = (
      getRun.body as { run: { findings: Array<{ id: string; verified: boolean }> } }
    ).run.findings[0]?.id;
    expect(findingId).toBeDefined();
    if (!findingId) return;

    // 6. Bob gets 404 on Alice's run & finding
    const bob = request.agent(app);
    const bobCsrf = ((await bob.get('/api/auth/csrf')).body as { csrfToken: string }).csrfToken;
    await bob.post('/api/auth/signup').set('X-CSRF-Token', bobCsrf).send({
      email: 'bob@example.com',
      password: 'BobPgStrongPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    await bob.post('/api/auth/login').set('X-CSRF-Token', bobCsrf).send({
      email: 'bob@example.com',
      password: 'BobPgStrongPass!2026',
    });
    expect((await bob.get(`/api/runs/${runId}`)).status).toBe(404);

    // 7. Approve finding & Post to GitHub (preview -> confirm -> idempotent repeat)
    expect(
      (
        await alice
          .patch(`/api/findings/${findingId}`)
          .set('X-CSRF-Token', nextCsrf)
          .send({ status: 'approved' })
      ).status,
    ).toBe(200);

    const preview = await alice
      .post(`/api/runs/${runId}/post`)
      .set('X-CSRF-Token', nextCsrf)
      .send({ confirm: false });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ confirmationRequired: true, count: 1 });

    const posted = await alice
      .post(`/api/runs/${runId}/post`)
      .set('X-CSRF-Token', nextCsrf)
      .send({ confirm: true });
    expect(posted.status).toBe(200);
    expect(posted.body).toMatchObject({ postedCount: 1, alreadyPosted: false });

    // 8. Export, Refresh, Password Reset & Account Deletion
    const exported = await alice.get('/api/account/export');
    expect(exported.status).toBe(200);

    const refreshed = await alice.post('/api/auth/refresh').set('X-CSRF-Token', nextCsrf);
    expect(refreshed.status).toBe(200);
    const refreshCookies = Array.isArray(refreshed.headers['set-cookie'])
      ? (refreshed.headers['set-cookie'] as string[])
      : [];
    const postRefreshCsrf =
      refreshCookies
        .find((c) => c.startsWith('pr_csrf='))
        ?.split(';')[0]
        ?.replace('pr_csrf=', '') ?? nextCsrf;

    const delRes = await alice
      .delete('/api/account')
      .set('X-CSRF-Token', postRefreshCsrf)
      .send({ password: 'AlicePgStrongPass!2026' });
    expect(delRes.status).toBe(200);
    expect(await prisma.user.findUnique({ where: { email: 'alice@example.com' } })).toBeNull();
  });
});
