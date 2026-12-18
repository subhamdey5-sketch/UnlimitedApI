import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { RunStreamManager } from '../src/agent/runnerService.js';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createGracefulShutdown } from '../src/server.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const validProdEnv = {
  NODE_ENV: 'production',
  PORT: '4000',
  CLIENT_ORIGIN: 'https://pr-review-copilot.vercel.app',
  DATABASE_URL:
    'postgresql://postgres.projref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require',
  DIRECT_URL:
    'postgresql://postgres.projref:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require',
  GEMINI_API_KEY: 'AIzaRealDeploymentKeyPlaceholderForTests12345',
  JWT_SECRET: 'b1e4c9f8a2d7e6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1',
  ENCRYPTION_KEY: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
  TOKEN_HASH_SECRET: 'f1e2d3c4b5a697887766554433221100ffeeddccbbaa9988',
};

function getSetCookies(res: request.Response): string[] {
  const raw: unknown = res.headers['set-cookie'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
}

describe('Deployment config, CORS lockdown, cookies, and graceful shutdown', () => {
  it('enforces strict production env validation and defaults to cross-site SameSite=None cookies', () => {
    const parsed = parseEnv(validProdEnv);
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.COOKIE_SECURE).toBe(true);
    expect(parsed.COOKIE_SAME_SITE).toBe('none');
    expect(parsed.DIRECT_URL).toBe(validProdEnv.DIRECT_URL);

    // Requires DIRECT_URL in production for Prisma migrations
    const { DIRECT_URL: _removed, ...withoutDirectUrl } = validProdEnv;
    expect(() => parseEnv(withoutDirectUrl)).toThrow(/DIRECT_URL/);

    // Rejects http:// and localhost origins in production
    expect(() =>
      parseEnv({
        ...validProdEnv,
        CLIENT_ORIGIN: 'http://pr-review-copilot.vercel.app',
      }),
    ).toThrow(/https:\/\//);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        CLIENT_ORIGIN: 'https://localhost:5173',
      }),
    ).toThrow(/localhost/);

    // Rejects example placeholder secrets in production
    expect(() =>
      parseEnv({
        ...validProdEnv,
        GEMINI_API_KEY: 'replace-with-your-gemini-api-key',
      }),
    ).toThrow(/GEMINI_API_KEY/);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        JWT_SECRET: 'replace-with-at-least-32-chars-random-jwt-secret-for-dev',
      }),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        ENCRYPTION_KEY: '0'.repeat(64),
      }),
    ).toThrow(/ENCRYPTION_KEY/);

    // Rejects SameSite=None when COOKIE_SECURE=false
    expect(() =>
      parseEnv({
        ...validProdEnv,
        NODE_ENV: 'development',
        CLIENT_ORIGIN: 'http://localhost:5173',
        COOKIE_SAME_SITE: 'none',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE/);

    // Rejects malformed COOKIE_DOMAIN
    expect(() =>
      parseEnv({
        ...validProdEnv,
        COOKIE_DOMAIN: 'https://example.com',
      }),
    ).toThrow(/COOKIE_DOMAIN/);
  });

  it('sets Express trust proxy to 1 and locks production CORS strictly to CLIENT_ORIGIN', async () => {
    const db = new InMemoryDatabase();
    const prodEnv = parseEnv(validProdEnv);
    const app = createApp({ env: prodEnv, db: db.asPrisma() });

    expect(app.get('trust proxy')).toBe(1);

    const allowedRes = await request(app)
      .get('/api/health')
      .set('Origin', 'https://pr-review-copilot.vercel.app');
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers['access-control-allow-origin']).toBe(
      'https://pr-review-copilot.vercel.app',
    );
    expect(allowedRes.headers['access-control-allow-credentials']).toBe('true');

    const disallowedRes = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');
    expect(disallowedRes.status).toBe(200);
    expect(disallowedRes.headers['access-control-allow-origin']).toBeUndefined();

    const disallowedMut = await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'https://evil.example.com');
    expect(disallowedMut.status).toBe(403);
  });

  it('emits SameSite=None; Secure cookies in production and returns fresh csrfToken on login and refresh', async () => {
    const db = new InMemoryDatabase();
    const prodEnv = parseEnv(validProdEnv);
    const app = createApp({ env: prodEnv, db: db.asPrisma() });

    const csrfRes = await request(app)
      .get('/api/auth/csrf')
      .set('Origin', 'https://pr-review-copilot.vercel.app');
    const csrfCookies = getSetCookies(csrfRes);
    const csrfCookieHeader = csrfCookies.find((c) => c.startsWith('pr_csrf=')) ?? '';
    expect(csrfCookieHeader).toContain('Secure');
    expect(csrfCookieHeader).toContain('SameSite=None');
    expect(csrfCookieHeader).not.toContain('Domain=');

    const csrfToken = (csrfRes.body as { csrfToken: string }).csrfToken;
    const csrfCookiePair = csrfCookieHeader.split(';')[0] ?? '';

    await request(app)
      .post('/api/auth/signup')
      .set('Origin', 'https://pr-review-copilot.vercel.app')
      .set('Cookie', [csrfCookiePair])
      .set('X-CSRF-Token', csrfToken)
      .send({
        email: 'deploy-user@example.com',
        password: 'DeployStrongPassphrase!2026',
        termsAccepted: true,
        privacyAccepted: true,
      });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://pr-review-copilot.vercel.app')
      .set('Cookie', [csrfCookiePair])
      .set('X-CSRF-Token', csrfToken)
      .send({
        email: 'deploy-user@example.com',
        password: 'DeployStrongPassphrase!2026',
      });

    expect(loginRes.status).toBe(200);
    const loginBody = loginRes.body as { user: { email: string }; csrfToken: string };
    expect(loginBody.user.email).toBe('deploy-user@example.com');
    expect(typeof loginBody.csrfToken).toBe('string');
    expect(loginBody.csrfToken.length).toBeGreaterThanOrEqual(32);

    const loginCookies = getSetCookies(loginRes);
    const accessCookie = loginCookies.find((c) => c.startsWith('pr_access='));
    const refreshCookie = loginCookies.find((c) => c.startsWith('pr_refresh='));
    const rotatedLoginCsrfCookie = loginCookies.find((c) => c.startsWith('pr_csrf='));
    expect(accessCookie).toContain('HttpOnly');
    expect(accessCookie).toContain('Secure');
    expect(accessCookie).toContain('SameSite=None');
    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('Secure');
    expect(refreshCookie).toContain('SameSite=None');
    expect(rotatedLoginCsrfCookie).toContain(`pr_csrf=${loginBody.csrfToken}`);

    // Subsequent cross-domain mutation uses the rotated csrfToken returned by /login JSON
    const refreshPair = refreshCookie?.split(';')[0] ?? '';
    const loginCsrfPair = rotatedLoginCsrfCookie?.split(';')[0] ?? '';
    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', 'https://pr-review-copilot.vercel.app')
      .set('Cookie', [refreshPair, loginCsrfPair])
      .set('X-CSRF-Token', loginBody.csrfToken);

    expect(refreshRes.status).toBe(200);
    const refreshBody = refreshRes.body as { csrfToken: string };
    expect(typeof refreshBody.csrfToken).toBe('string');
    expect(refreshBody.csrfToken).not.toBe(loginBody.csrfToken);
  });

  it('gracefully closes SSE streams, HTTP server, timers, and Prisma on shutdown signal', async () => {
    const streamManager = new RunStreamManager();
    const receivedFrames: string[] = [];
    streamManager.subscribe('run-1', (frame) => {
      receivedFrames.push(frame.type);
    });

    const retentionTimer = setInterval(() => {}, 60_000);
    const serverClose = vi.fn((cb?: (err?: Error) => void) => {
      cb?.();
    });
    const dbDisconnect = vi.fn().mockResolvedValue(undefined);
    const onExit = vi.fn();

    const shutdown = createGracefulShutdown({
      server: { close: serverClose } as never,
      db: { $disconnect: dbDisconnect },
      streamManager,
      retentionTimer,
      onExit,
    });

    await shutdown('SIGTERM', 0);
    // Repeated signal must be a no-op
    await shutdown('SIGINT', 0);

    expect(receivedFrames).toEqual(['shutdown']);
    expect(serverClose).toHaveBeenCalledTimes(1);
    expect(dbDisconnect).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith(0);
  });
});
