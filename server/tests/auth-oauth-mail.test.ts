import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import {
  buildPasswordResetEmail,
  createAuthEmailDispatcher,
  type SmtpSendOptions,
} from '../src/lib/mailer.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const baseEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'https://copilot.example.vercel.app',
  COOKIE_SAME_SITE: 'lax',
  COOKIE_SECURE: 'false',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'test-gemini-key',
  JWT_SECRET: 'jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOKEN_HASH_SECRET: 'token-hash-secret-at-least-32-chars-long',
  SMTP_USER: 'rasmiranjandhal0@gmail.com',
  SMTP_PASS: 'test-gmail-app-password',
  SMTP_FROM: 'PR Review Copilot <rasmiranjandhal0@gmail.com>',
  GOOGLE_CLIENT_ID: 'google-client-id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
});

function getSetCookies(res: request.Response): string[] {
  const raw = res.headers['set-cookie'];
  return Array.isArray(raw) ? raw : [];
}

describe('Google OAuth & Customized Forgot-Password Email', () => {
  it('completes Google OAuth flow, validates state, stores consents, sets cookies, and redirects to /dashboard', async () => {
    const db = new InMemoryDatabase();
    const app = createApp({
      env: baseEnv,
      db: db.asPrisma(),
      exchangeGoogleCode: ({ code }) => {
        if (code === 'unverified-code') {
          return Promise.resolve({ email: 'unverified@gmail.com', emailVerified: false });
        }
        return Promise.resolve({ email: 'oauth-dev@gmail.com', emailVerified: true });
      },
    });

    const agent = request.agent(app);
    const startRes = await agent.get('/api/auth/google');
    expect(startRes.status).toBe(302);
    const location = startRes.headers['location'] as string;
    expect(location).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    const authUrl = new URL(location);
    const state = authUrl.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(10);

    // Mismatched state is rejected cleanly (separate request without matching state cookie)
    const badStateRes = await request(app).get('/api/auth/google/callback?code=ok&state=wrong-state');
    expect(badStateRes.status).toBe(302);
    expect(badStateRes.headers['location']).toContain('/login?oauth_error=');

    // Valid callback creates verified user + consents + session cookies and redirects to /dashboard
    const cbRes = await agent.get(
      `/api/auth/google/callback?code=valid-code&state=${encodeURIComponent(state)}`,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers['location']).toBe('https://copilot.example.vercel.app/dashboard');

    const cbCookies = getSetCookies(cbRes);
    expect(cbCookies.some((c) => c.startsWith('pr_access='))).toBe(true);
    expect(cbCookies.some((c) => c.startsWith('pr_refresh='))).toBe(true);
    expect(cbCookies.some((c) => c.startsWith('pr_csrf='))).toBe(true);

    expect(db.users).toHaveLength(1);
    expect(db.users[0]?.email).toBe('oauth-dev@gmail.com');
    expect(db.users[0]?.emailVerified).toBe(true);
    expect(db.consents).toHaveLength(2);
    expect(db.auditLogs.some((a) => a.action === 'google_oauth_signup')).toBe(true);
  });

  it('builds and dispatches a customized forgot-password email from rasmiranjandhal0@gmail.com', async () => {
    const sentMails: SmtpSendOptions[] = [];
    const dispatcher = createAuthEmailDispatcher(baseEnv, (mail) => {
      sentMails.push(mail);
      return Promise.resolve();
    });

    const db = new InMemoryDatabase();
    const app = createApp({
      env: baseEnv,
      db: db.asPrisma(),
      onTokenGenerated: dispatcher,
    });

    const agent = request.agent(app);
    const csrf = ((await agent.get('/api/auth/csrf')).body as { csrfToken: string }).csrfToken;

    await agent.post('/api/auth/signup').set('X-CSRF-Token', csrf).send({
      email: 'reset-target@example.com',
      password: 'VeryStrongSignupPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });
    sentMails.length = 0;

    const forgotRes = await agent
      .post('/api/auth/forgot-password')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'reset-target@example.com' });
    expect(forgotRes.status).toBe(202);

    expect(sentMails).toHaveLength(1);
    const mail = sentMails[0];
    expect(mail?.from).toBe('PR Review Copilot <rasmiranjandhal0@gmail.com>');
    expect(mail?.user).toBe('rasmiranjandhal0@gmail.com');
    expect(mail?.host).toBe('smtp.gmail.com');
    expect(mail?.to).toBe('reset-target@example.com');
    expect(mail?.subject).toContain('Reset your PR Review Copilot');
    expect(mail?.html).toContain('Reset My Password');
    expect(mail?.html).toContain('https://copilot.example.vercel.app/reset-password?token=');
    expect(mail?.text).toContain('rasmiranjandhal0@gmail.com');

    // Also verify HTML escaping in template builder
    const escaped = buildPasswordResetEmail({
      recipientEmail: '<script>alert(1)</script>@example.com',
      resetUrl: 'https://copilot.example.vercel.app/reset-password?token=abc',
      expiresMinutes: 30,
      supportEmail: 'rasmiranjandhal0@gmail.com',
    });
    expect(escaped.html).not.toContain('<script>');
    expect(escaped.html).toContain('&lt;script&gt;');
  });
});
