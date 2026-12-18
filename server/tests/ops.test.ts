import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { runEnvCheck } from '../scripts/check-env.js';
import { runSmokeTests } from '../scripts/smoke-test.js';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const baseTestEnv = {
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  COOKIE_SAME_SITE: 'strict',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'test-gemini-key',
  JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOKEN_HASH_SECRET: 'test-token-hash-secret-at-least-32-chars',
};

describe('check-env, smoke-test scripts & GET /api/runs/:id/steps polling endpoint', () => {
  it('check-env validates config without leaking secrets and names missing variables loudly', () => {
    const summary = runEnvCheck({
      NODE_ENV: 'production',
      PORT: '10000',
      CLIENT_ORIGIN: 'https://pr-review-copilot.vercel.app',
      COOKIE_SAME_SITE: 'strict',
      COOKIE_SECURE: 'true',
      DATABASE_URL:
        'postgresql://postgres.abc:super-secret-pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true',
      DIRECT_URL:
        'postgresql://postgres.abc:super-secret-pw@aws-0-ap-south-1.pooler.supabase.com:5432/postgres',
      GEMINI_API_KEY: 'real-gemini-value-not-logged',
      JWT_SECRET: 'prod-jwt-secret-value-at-least-32-chars-not-logged',
      ENCRYPTION_KEY: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
      TOKEN_HASH_SECRET: 'prod-token-hash-secret-at-least-32-chars-not-logged',
    });

    expect(summary.nodeEnv).toBe('production');
    expect(summary.databaseHost).toBe(
      'postgresql://aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
    );
    expect(JSON.stringify(summary)).not.toContain('super-secret-pw');
    expect(JSON.stringify(summary)).not.toContain('real-gemini-value');

    expect(() =>
      runEnvCheck({
        NODE_ENV: 'production',
        CLIENT_ORIGIN: 'https://pr-review-copilot.vercel.app',
        DATABASE_URL: 'postgresql://postgres:pw@db.example.com:6543/postgres?pgbouncer=true',
        DIRECT_URL: 'postgresql://postgres:pw@db.example.com:5432/postgres',
        JWT_SECRET: 'prod-jwt-secret-value-at-least-32-chars',
        ENCRYPTION_KEY: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
      }),
    ).toThrow(/GEMINI_API_KEY/);
  });

  it('smoke-test passes against a healthy server and fails loudly if /api/health returns 503', async () => {
    const db = new InMemoryDatabase();
    const env = parseEnv(baseTestEnv);
    const app = createApp({ env, db: db.asPrisma() });

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => {
      server.once('listening', () => {
        resolve();
      });
    });

    try {
      const address = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${String(address.port)}`;

      const passed = await runSmokeTests(baseUrl);
      expect(passed.map((p) => p.name)).toEqual([
        'GET /api/health',
        'Security headers',
        'GET /api/runs (unauthenticated)',
        'POST /api/auth/signup (no consent)',
        'POST /api/auth/login (invalid creds)',
      ]);

      db.healthy = false;
      await expect(runSmokeTests(baseUrl)).rejects.toThrow(/503/);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }
  });

  it('GET /api/runs/:id/steps enforces auth, user ownership, and seq > after ordering', async () => {
    const db = new InMemoryDatabase();
    const prisma = db.asPrisma();
    const env = parseEnv(baseTestEnv);
    const tokens: Array<{ token: string }> = [];
    const app = createApp({
      env,
      db: prisma,
      onTokenGenerated: (p) => {
        tokens.push({ token: p.token });
      },
    });

    const alice = request.agent(app);
    const aliceCsrf = ((await alice.get('/api/auth/csrf')).body as { csrfToken: string }).csrfToken;
    await alice.post('/api/auth/signup').set('X-CSRF-Token', aliceCsrf).send({
      email: 'steps-alice@example.com',
      password: 'AliceStepsStrongPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    const verifyToken = tokens[0]?.token ?? '';
    await alice
      .post('/api/auth/verify-email')
      .set('X-CSRF-Token', aliceCsrf)
      .send({ token: verifyToken });
    await alice.post('/api/auth/login').set('X-CSRF-Token', aliceCsrf).send({
      email: 'steps-alice@example.com',
      password: 'AliceStepsStrongPass!2026',
    });

    const aliceUser = await prisma.user.findUnique({ where: { email: 'steps-alice@example.com' } });
    expect(aliceUser).not.toBeNull();
    if (!aliceUser) return;

    const run = await prisma.reviewRun.create({
      data: {
        userId: aliceUser.id,
        sourceType: 'upload',
        sourceRef: 'upload:1-files',
        status: 'running',
      },
    });
    await prisma.runStep.create({ data: { runId: run.id, seq: 1, kind: 'plan', payload: {} } });
    await prisma.runStep.create({
      data: { runId: run.id, seq: 2, kind: 'tool_call', payload: { tool: 'read_file' } },
    });
    await prisma.runStep.create({
      data: { runId: run.id, seq: 3, kind: 'final', payload: { summary: 'Done' } },
    });

    expect((await request(app).get(`/api/runs/${run.id}/steps`)).status).toBe(401);

    const resAfter1 = await alice.get(`/api/runs/${run.id}/steps?after=1`);
    expect(resAfter1.status).toBe(200);
    expect(resAfter1.body).toMatchObject({
      status: 'running',
      steps: [
        { seq: 2, kind: 'tool_call' },
        { seq: 3, kind: 'final' },
      ],
    });

    const bob = request.agent(app);
    const bobCsrf = ((await bob.get('/api/auth/csrf')).body as { csrfToken: string }).csrfToken;
    await bob.post('/api/auth/signup').set('X-CSRF-Token', bobCsrf).send({
      email: 'steps-bob@example.com',
      password: 'BobStepsStrongPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    const bobToken = tokens[1]?.token ?? '';
    await bob.post('/api/auth/verify-email').set('X-CSRF-Token', bobCsrf).send({ token: bobToken });
    await bob.post('/api/auth/login').set('X-CSRF-Token', bobCsrf).send({
      email: 'steps-bob@example.com',
      password: 'BobStepsStrongPass!2026',
    });

    expect((await bob.get(`/api/runs/${run.id}/steps?after=0`)).status).toBe(404);
  });
});
