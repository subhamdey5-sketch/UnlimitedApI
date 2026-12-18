import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'test-gemini-key',
  JWT_SECRET: 'jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
});

describe('GET /api/health & security headers', () => {
  it('returns 200 ok with Helmet security headers and no X-Powered-By', async () => {
    const db = new InMemoryDatabase();
    const app = createApp({ env: testEnv, db: db.asPrisma() });

    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      status: 'ok',
      service: 'pr-review-copilot-api',
      env: 'test',
    });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(res.body).toMatchObject({ database: 'connected' });
  });

  it('returns 503 when the database is unreachable', async () => {
    const db = new InMemoryDatabase();
    db.healthy = false;
    const app = createApp({ env: testEnv, db: db.asPrisma() });

    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      ok: false,
      status: 'unavailable',
      database: 'unreachable',
      service: 'pr-review-copilot-api',
      env: 'test',
    });
  });
});
