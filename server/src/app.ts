import type { BaseLlm } from '@google/adk';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { CtoStreamManager } from './agent/ctoRunnerService.js';
import { RestGitHubPrClient } from './agent/githubClient.js';
import { RunStreamManager } from './agent/runnerService.js';
import type { GitHubPrClient } from './agent/types.js';
import type { AppEnv } from './config/env.js';
import type { CookiePolicy } from './lib/cookies.js';
import type { DbClient } from './lib/prisma.js';
import { DailyGeminiQuota } from './lib/quota.js';
import { createCsrfMiddleware } from './middleware/csrf.middleware.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { createAccountRouter } from './routes/account.routes.js';
import { createAssistantRouter } from './routes/assistant.routes.js';
import { createAuthRouter, type GoogleCodeExchanger } from './routes/auth.routes.js';
import { createCtoRouter } from './routes/cto.routes.js';
import { createFindingsRouter } from './routes/findings.routes.js';
import { createGitHubRouter } from './routes/github.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createReviewsRouter } from './routes/reviews.routes.js';
import { createRunsRouter } from './routes/runs.routes.js';
import { AccountService } from './services/account.service.js';
import { AuthService, type TokenDispatcher } from './services/auth.service.js';
import { GitHubService } from './services/github.service.js';

export interface CreateAppOptions {
  env: AppEnv;
  db: DbClient;
  onTokenGenerated?: TokenDispatcher;
  githubClient?: GitHubPrClient;
  model?: string | BaseLlm;
  dailyQuota?: DailyGeminiQuota;
  streamManager?: RunStreamManager;
  ctoStreamManager?: CtoStreamManager;
  exchangeGoogleCode?: GoogleCodeExchanger;
}

export function createApp({
  env,
  db,
  onTokenGenerated,
  githubClient,
  model,
  dailyQuota,
  streamManager,
  ctoStreamManager,
  exchangeGoogleCode,
}: CreateAppOptions): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      strictTransportSecurity: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
      },
      xPoweredBy: false,
    }),
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || origin === env.CLIENT_ORIGIN) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
    }),
  );

  // Allow up to ~2.5MB on file-upload endpoints (10 x 200KB); keep all other routes capped at 64KB
  app.post('/api/runs', express.json({ limit: '2500kb' }));
  app.post('/api/cto/sessions', express.json({ limit: '2500kb' }));
  app.use(express.json({ limit: '64kb' }));

  app.use(cookieParser());
  app.use(createCsrfMiddleware(env.CLIENT_ORIGIN));

  const authService = new AuthService({ db, env, onTokenGenerated });
  const accountService = new AccountService(db, env);
  const resolvedStreamManager = streamManager ?? new RunStreamManager();
  const resolvedCtoStreamManager = ctoStreamManager ?? new CtoStreamManager();
  const resolvedGitHubClient = githubClient ?? new RestGitHubPrClient();
  const githubService = new GitHubService(db, env, resolvedGitHubClient);
  const resolvedQuota = dailyQuota ?? new DailyGeminiQuota(env.DAILY_GEMINI_CALL_CAP);

  const cookiePolicy: CookiePolicy = {
    secure: env.NODE_ENV === 'production' || env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    domain: env.COOKIE_DOMAIN,
  };

  app.use('/api', createHealthRouter(env, db));
  app.use(
    '/api/auth',
    createAuthRouter(authService, env.JWT_SECRET, cookiePolicy, {
      env,
      exchangeGoogleCode,
    }),
  );
  app.use('/api/account', createAccountRouter(accountService, env.JWT_SECRET, cookiePolicy));
  app.use('/api/assistant', createAssistantRouter({ env, dailyQuota: resolvedQuota, model }));
  app.use('/api/github', createGitHubRouter(githubService, env.JWT_SECRET));
  app.use('/api/findings', createFindingsRouter(db, env.JWT_SECRET));
  app.use('/api/reviews', createReviewsRouter(db, env.JWT_SECRET));
  app.use(
    '/api/runs',
    createRunsRouter({
      db,
      env,
      githubClient: resolvedGitHubClient,
      githubService,
      streamManager: resolvedStreamManager,
      dailyQuota: resolvedQuota,
      model,
    }),
  );
  app.use(
    '/api/cto',
    createCtoRouter({
      db,
      env,
      githubClient: resolvedGitHubClient,
      streamManager: resolvedCtoStreamManager,
      dailyQuota: resolvedQuota,
      model,
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
