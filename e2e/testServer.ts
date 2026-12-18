import express from 'express';
import { BaseLlm, type BaseLlmConnection, type LlmRequest, type LlmResponse } from '@google/adk';
import type {
  GitHubPostReviewResult,
  GitHubPrClient,
  GitHubReviewCommentInput,
  ParsedPrUrl,
} from '../server/src/agent/types.js';
import { createApp } from '../server/src/app.js';
import { parseEnv } from '../server/src/config/env.js';
import { InMemoryDatabase } from '../server/tests/helpers/inMemoryPrisma.js';

function executedToolNames(req: LlmRequest): Set<string> {
  const names = new Set<string>();
  for (const content of req.contents) {
    for (const part of content.parts ?? []) {
      const fnName = part.functionResponse?.name;
      if (typeof fnName === 'string') {
        names.add(fnName);
      }
    }
  }
  return names;
}

class E2EStubLlm extends BaseLlm {
  constructor() {
    super({ model: 'gemini-2.5-flash' });
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async *generateContentAsync(llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void> {
    const done = executedToolNames(llmRequest);

    if (!done.has('create_plan')) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'e2e-plan',
                name: 'create_plan',
                args: { steps: ['Fetch PR diff', 'Read src/auth.ts', 'Propose verified findings'] },
              },
            },
          ],
        },
      };
      return;
    }

    if (!done.has('fetch_pr_diff')) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'e2e-fetch',
                name: 'fetch_pr_diff',
                args: { prUrl: 'https://github.com/octocat/hello-world/pull/42' },
              },
            },
          ],
        },
      };
      return;
    }

    if (!done.has('read_file')) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'e2e-read',
                name: 'read_file',
                args: { path: 'src/auth.ts', startLine: 1, endLine: 10 },
              },
            },
          ],
        },
      };
      return;
    }

    if (!done.has('propose_finding')) {
      yield {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'e2e-finding',
                name: 'propose_finding',
                args: {
                  file_path: 'src/auth.ts',
                  line_start: 2,
                  line_end: 3,
                  severity: 'high',
                  title: 'Unverified JWT decoded without signature check',
                  explanation: 'jwt.decode() skips cryptographic signature verification.',
                  suggested_fix: 'Use jwt.verify(token, secret, { algorithms: ["HS256"] }).',
                  confidence: 'high',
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
        parts: [{ text: 'Review complete: 1 verified high-severity finding.' }],
      },
    };
  }

  connect(_req: LlmRequest): Promise<BaseLlmConnection> {
    return Promise.reject(new Error('unused'));
  }
}

const port = Number(process.env['PORT'] ?? 4000);
const env = parseEnv({
  NODE_ENV: 'test',
  PORT: String(port),
  CLIENT_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_e2e',
  GEMINI_API_KEY: 'e2e-stub-gemini-key',
  JWT_SECRET: 'e2e-jwt-secret-at-least-32-characters-long',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOKEN_HASH_SECRET: 'e2e-token-hash-secret-at-least-32-characters',
  DAILY_GEMINI_CALL_CAP: '500',
});

const postedToMockGitHub: Array<{ prUrl: string; comments: GitHubReviewCommentInput[] }> = [];

const mockGitHub: GitHubPrClient = {
  validateTokenScopes: () => Promise.resolve({ valid: true, scopes: ['repo'] }),
  fetchPullRequest: (pr: ParsedPrUrl) => {
    const code = [
      'import jwt from "jsonwebtoken";',
      'export function readUser(token: string) {',
      '  return jwt.decode(token);',
      '}',
    ].join('\n');

    return Promise.resolve({
      title: `E2E PR #${String(pr.pullNumber)}`,
      headSha: 'e2eheadsha',
      baseSha: 'e2ebasesha',
      files: [
        {
          filename: 'src/auth.ts',
          status: 'modified',
          patch: `@@ -1,4 +1,4 @@\n+${code}`,
          rawContent: code,
          bytes: Buffer.byteLength(code, 'utf8'),
        },
      ],
    });
  },
  postPrReviewComments: (
    pr: ParsedPrUrl,
    _token: string,
    comments: GitHubReviewCommentInput[],
  ): Promise<GitHubPostReviewResult> => {
    postedToMockGitHub.push({ prUrl: pr.canonicalUrl, comments });
    return Promise.resolve({
      reviewId: 9001,
      htmlUrl: `${pr.canonicalUrl}#pullrequestreview-9001`,
    });
  },
};

const db = new InMemoryDatabase();
const app = createApp({
  env,
  db: db.asPrisma(),
  githubClient: mockGitHub,
  model: new E2EStubLlm(),
});

// Mount E2E inspection endpoint ahead of app's 404 handler
const rootApp = express();
rootApp.get('/__e2e/posted', (_req, res) => {
  res.status(200).json({ posted: postedToMockGitHub });
});
rootApp.use(app);

const httpServer = rootApp.listen(port, () => {
  console.info(`E2E test server listening on http://localhost:${String(port)}`);
});

const closeTestServer = () => {
  httpServer.closeAllConnections();
  httpServer.close(() => {
    process.exit(0);
  });
};

process.once('SIGTERM', closeTestServer);
process.once('SIGINT', closeTestServer);
