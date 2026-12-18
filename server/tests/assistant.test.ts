import { BaseLlm, type BaseLlmConnection, type LlmRequest, type LlmResponse } from '@google/adk';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { DailyGeminiQuota } from '../src/lib/quota.js';
import { InMemoryDatabase } from './helpers/inMemoryPrisma.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'AIzaTestSecretGeminiKey1234567890abcdef',
  JWT_SECRET: 'jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOKEN_HASH_SECRET: 'token-hash-secret-at-least-32-chars-long',
});

class ScriptedAssistantModel extends BaseLlm {
  private turn = 0;

  constructor(private readonly responder: (req: LlmRequest, turn: number) => LlmResponse) {
    super({ model: 'gemini-2.5-flash' });
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async *generateContentAsync(llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void> {
    const currentTurn = this.turn;
    this.turn += 1;
    yield this.responder(llmRequest, currentTurn);
  }

  connect(_req: LlmRequest): Promise<BaseLlmConnection> {
    return Promise.reject(new Error('Live connect not used in tests'));
  }
}

async function signupAndLogin(
  app: ReturnType<typeof createApp>,
  email: string,
  tokens: Array<{ token: string; purpose: string }>,
) {
  const agent = request.agent(app);
  const csrfRes = await agent.get('/api/auth/csrf');
  const csrf = (csrfRes.body as { csrfToken: string }).csrfToken;

  await agent.post('/api/auth/signup').set('X-CSRF-Token', csrf).send({
    email,
    password: 'StrongAssistantPass!2026',
    termsAccepted: true,
    privacyAccepted: true,
  });

  const verifyEntry = tokens.find((t) => t.purpose === 'email_verification');
  if (verifyEntry) {
    await agent
      .post('/api/auth/verify-email')
      .set('X-CSRF-Token', csrf)
      .send({ token: verifyEntry.token });
  }

  const loginRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrf).send({
    email,
    password: 'StrongAssistantPass!2026',
  });
  const setCookies = Array.isArray(loginRes.headers['set-cookie'])
    ? (loginRes.headers['set-cookie'] as string[])
    : [];
  const nextCsrf =
    setCookies
      .find((c) => c.startsWith('pr_csrf='))
      ?.split(';')[0]
      ?.replace('pr_csrf=', '') ?? csrf;

  return { agent, csrf: nextCsrf };
}

describe('Tiny Navigation & Chat Assistant (/api/assistant/chat)', () => {
  it('requires authentication and validates request body with Zod', async () => {
    const db = new InMemoryDatabase();
    const tokens: Array<{ token: string; purpose: string }> = [];
    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      onTokenGenerated: (input) => {
        tokens.push({ token: input.token, purpose: input.purpose });
      },
      model: new ScriptedAssistantModel(() => ({
        content: { role: 'model', parts: [{ text: 'Hello!' }] },
        turnComplete: true,
      })),
    });

    const unauthCsrfRes = await request(app).get('/api/auth/csrf');
    const unauthCsrf = (unauthCsrfRes.body as { csrfToken: string }).csrfToken;
    const rawCookie = unauthCsrfRes.headers['set-cookie'];
    const unauthCookie = Array.isArray(rawCookie) ? rawCookie : [];

    const unauthRes = await request(app)
      .post('/api/assistant/chat')
      .set('Cookie', unauthCookie)
      .set('X-CSRF-Token', unauthCsrf)
      .send({ message: 'Take me to settings' });
    expect(unauthRes.status).toBe(401);

    const { agent, csrf } = await signupAndLogin(app, 'botuser@example.com', tokens);
    const badRes = await agent
      .post('/api/assistant/chat')
      .set('X-CSRF-Token', csrf)
      .send({ message: '' });
    expect(badRes.status).toBe(400);
  });

  it('uses @google/adk suggest_navigation tool, returns reply + navigations, and enforces daily quota', async () => {
    const db = new InMemoryDatabase();
    const tokens: Array<{ token: string; purpose: string }> = [];
    const quota = new DailyGeminiQuota(1);

    const model = new ScriptedAssistantModel((_req, turn) => {
      if (turn === 0) {
        return {
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'nav_1',
                  name: 'suggest_navigation',
                  args: {
                    path: '/cto',
                    label: 'Open AI CTO Chat',
                    reason: 'Plan your architecture across 7 workstreams.',
                  },
                },
              },
            ],
          },
          turnComplete: false,
        };
      }
      return {
        content: {
          role: 'model',
          parts: [
            {
              text: 'You can plan your project in the AI CTO Chat workspace. Click below to jump there!',
            },
          ],
        },
        turnComplete: true,
      };
    });

    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      dailyQuota: quota,
      onTokenGenerated: (input) => {
        tokens.push({ token: input.token, purpose: input.purpose });
      },
      model,
    });

    const { agent, csrf } = await signupAndLogin(app, 'navuser@example.com', tokens);

    const res = await agent
      .post('/api/assistant/chat')
      .set('X-CSRF-Token', csrf)
      .send({
        message: 'Where can I plan my architecture?',
        currentPath: '/dashboard',
        history: [{ role: 'user', content: 'Hi!' }],
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      reply: 'You can plan your project in the AI CTO Chat workspace. Click below to jump there!',
      navigations: [
        {
          path: '/cto',
          label: 'Open AI CTO Chat',
          reason: 'Plan your architecture across 7 workstreams.',
        },
      ],
    });

    const quotaRes = await agent
      .post('/api/assistant/chat')
      .set('X-CSRF-Token', csrf)
      .send({ message: 'One more question' });
    expect(quotaRes.status).toBe(429);
    expect(quotaRes.headers['retry-after']).toBeDefined();
  });
});
