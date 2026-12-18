import { BaseLlm, type BaseLlmConnection, type LlmRequest, type LlmResponse } from '@google/adk';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parseGitHubTargetUrl } from '../src/agent/githubClient.js';
import type { GitHubPrClient } from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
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

class StubModel extends BaseLlm {
  constructor() {
    super({ model: 'gemini-2.5-flash' });
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async *generateContentAsync(_req: LlmRequest): AsyncGenerator<LlmResponse, void> {
    yield {
      content: { role: 'model', parts: [{ text: 'Repository review complete.' }] },
      turnComplete: true,
    };
  }

  connect(_req: LlmRequest): Promise<BaseLlmConnection> {
    return Promise.reject(new Error('unused'));
  }
}

describe('GitHub Repo Target & Connector', () => {
  it('parses both repository URLs and pull request URLs', () => {
    const repo = parseGitHubTargetUrl('https://github.com/subhamdey5-sketch/UnlimitedApI/');
    expect(repo).toEqual({
      kind: 'repo',
      owner: 'subhamdey5-sketch',
      repo: 'UnlimitedApI',
      canonicalUrl: 'https://github.com/subhamdey5-sketch/UnlimitedApI',
    });

    const pr = parseGitHubTargetUrl('https://github.com/subhamdey5-sketch/UnlimitedApI/pull/2');
    expect(pr).toEqual({
      kind: 'pr',
      owner: 'subhamdey5-sketch',
      repo: 'UnlimitedApI',
      pullNumber: 2,
      canonicalUrl: 'https://github.com/subhamdey5-sketch/UnlimitedApI/pull/2',
    });
  });

  it('lists connected GitHub repos via GET /api/github/repos and accepts repo URLs on POST /api/runs', async () => {
    const db = new InMemoryDatabase();
    const tokens: Array<{ token: string; purpose: string }> = [];

    const mockGitHubClient: GitHubPrClient = {
      fetchPullRequest: () =>
        Promise.resolve({ title: 'PR', headSha: 'a', baseSha: 'b', files: [] }),
      fetchRepository: (repo) =>
        Promise.resolve({
          title: `${repo.owner}/${repo.repo} (main)`,
          headSha: 'main',
          baseSha: 'main',
          openPullRequests: [
            {
              number: 2,
              title: 'Sample PR',
              htmlUrl: `https://github.com/${repo.owner}/${repo.repo}/pull/2`,
            },
          ],
          files: [
            {
              filename: 'src/index.ts',
              status: 'modified',
              rawContent: 'export const ok = true;\n',
              bytes: 24,
            },
          ],
        }),
      validateTokenScopes: () => Promise.resolve({ valid: true, scopes: ['repo'] }),
      listUserRepos: () =>
        Promise.resolve([
          {
            id: 101,
            fullName: 'subhamdey5-sketch/UnlimitedApI',
            htmlUrl: 'https://github.com/subhamdey5-sketch/UnlimitedApI',
            private: false,
            defaultBranch: 'main',
            description: 'Webplanner repo',
            openIssuesCount: 1,
            updatedAt: '2026-12-18T00:00:00Z',
          },
        ]),
    };

    const app = createApp({
      env: testEnv,
      db: db.asPrisma(),
      githubClient: mockGitHubClient,
      model: new StubModel(),
      onTokenGenerated: (item) => {
        tokens.push({ token: item.token, purpose: item.purpose });
      },
    });

    const agent = request.agent(app);
    const csrfRes = await agent.get('/api/auth/csrf');
    const csrf = (csrfRes.body as { csrfToken: string }).csrfToken;

    await agent.post('/api/auth/signup').set('X-CSRF-Token', csrf).send({
      email: 'connector@example.com',
      password: 'StrongConnectorPass!2026',
      termsAccepted: true,
      privacyAccepted: true,
    });

    const verifyToken = tokens.find((t) => t.purpose === 'email_verification');
    if (verifyToken) {
      await agent
        .post('/api/auth/verify-email')
        .set('X-CSRF-Token', csrf)
        .send({ token: verifyToken.token });
    }

    const loginRes = await agent.post('/api/auth/login').set('X-CSRF-Token', csrf).send({
      email: 'connector@example.com',
      password: 'StrongConnectorPass!2026',
    });
    const cookies = Array.isArray(loginRes.headers['set-cookie'])
      ? (loginRes.headers['set-cookie'] as string[])
      : [];
    const nextCsrf =
      cookies
        .find((c) => c.startsWith('pr_csrf='))
        ?.split(';')[0]
        ?.replace('pr_csrf=', '') ?? csrf;

    const initialRepos = await agent.get('/api/github/repos');
    expect(initialRepos.status).toBe(200);
    expect(initialRepos.body).toEqual({ connected: false, repos: [] });

    const saveRes = await agent
      .post('/api/github/token')
      .set('X-CSRF-Token', nextCsrf)
      .send({ token: 'ghp_1234567890abcdef1234567890abcdef1234' });
    expect(saveRes.status).toBe(201);

    const connectedRepos = await agent.get('/api/github/repos');
    expect(connectedRepos.status).toBe(200);
    expect(connectedRepos.body).toMatchObject({
      connected: true,
      repos: [
        {
          id: 101,
          fullName: 'subhamdey5-sketch/UnlimitedApI',
          htmlUrl: 'https://github.com/subhamdey5-sketch/UnlimitedApI',
        },
      ],
    });

    const runRes = await agent.post('/api/runs').set('X-CSRF-Token', nextCsrf).send({
      sourceType: 'github_pr',
      prUrl: 'https://github.com/subhamdey5-sketch/UnlimitedApI',
    });
    expect(runRes.status).toBe(201);
    expect((runRes.body as { run: { sourceRef: string } }).run.sourceRef).toBe(
      'https://github.com/subhamdey5-sketch/UnlimitedApI',
    );
  });
});
