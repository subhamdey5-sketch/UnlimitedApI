import path from 'node:path';
import type { BaseLlm } from '@google/adk';
import { Router } from 'express';
import { z } from 'zod';
import { parseGitHubPrUrl } from '../agent/githubClient.js';
import {
  executeReviewRun,
  type RunStreamManager,
  type StreamFrame,
} from '../agent/runnerService.js';
import { sanitizeRepoPath } from '../agent/tools.js';
import type { GitHubPrClient, WorkspaceFile } from '../agent/types.js';
import type { AppEnv } from '../config/env.js';
import type { DbClient } from '../lib/prisma.js';
import type { DailyGeminiQuota } from '../lib/quota.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import { createRunsPerUserLimiter } from '../middleware/rateLimit.middleware.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.middleware.js';
import type { GitHubService } from '../services/github.service.js';

export const MAX_UPLOAD_FILES = 10;
export const MAX_UPLOAD_FILE_BYTES = 200 * 1024; // 200 KB each

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.cpp',
  '.c',
  '.h',
  '.hpp',
  '.sql',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.sh',
  '.css',
  '.html',
  '.prisma',
]);

const createRunSchema = z.discriminatedUnion('sourceType', [
  z.object({
    sourceType: z.literal('github_pr'),
    prUrl: z.string().trim().min(1).max(500),
  }),
  z.object({
    sourceType: z.literal('upload'),
    files: z
      .array(
        z.object({
          path: z.string().trim().min(1).max(260),
          content: z.string(),
        }),
      )
      .min(1, 'At least 1 file is required')
      .max(MAX_UPLOAD_FILES, `Maximum ${String(MAX_UPLOAD_FILES)} files allowed per upload`),
  }),
]);

const listRunsQuerySchema = z.object({
  cursor: z.string().uuid('Cursor must be a valid UUID').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const stepsPollingQuerySchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
});

const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid run ID'),
});

const postRunSchema = z.object({
  confirm: z.boolean().default(false),
});

export interface RunsRouterDeps {
  db: DbClient;
  env: AppEnv;
  githubClient: GitHubPrClient;
  githubService: GitHubService;
  streamManager: RunStreamManager;
  dailyQuota: DailyGeminiQuota;
  model?: string | BaseLlm;
}

export function createRunsRouter({
  db,
  env,
  githubClient,
  githubService,
  streamManager,
  dailyQuota,
  model,
}: RunsRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth(env.JWT_SECRET);
  const runsPerUserLimiter = createRunsPerUserLimiter();

  const stagedUploads = new Map<string, Map<string, WorkspaceFile>>();

  router.post(
    '/',
    requireAuth,
    runsPerUserLimiter,
    validateBody(createRunSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      dailyQuota.assertAvailable();

      const body = req.body as z.infer<typeof createRunSchema>;
      let sourceRef = '';
      let initialFiles: Map<string, WorkspaceFile> | undefined;

      if (body.sourceType === 'github_pr') {
        try {
          sourceRef = parseGitHubPrUrl(body.prUrl).canonicalUrl;
        } catch (err) {
          sendApiError(
            res,
            400,
            'VALIDATION_ERROR',
            err instanceof Error ? err.message : 'Invalid GitHub PR URL.',
          );
          return;
        }
      } else {
        const fileMap = new Map<string, WorkspaceFile>();

        for (const f of body.files) {
          let safePath: string;
          try {
            safePath = sanitizeRepoPath(f.path);
          } catch (err) {
            sendApiError(
              res,
              400,
              'VALIDATION_ERROR',
              err instanceof Error ? err.message : 'Invalid uploaded file path.',
            );
            return;
          }

          const ext = path.posix.extname(safePath).toLowerCase();
          if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
            sendApiError(
              res,
              400,
              'VALIDATION_ERROR',
              `Disallowed file extension "${ext || '(none)'}" for "${safePath}".`,
            );
            return;
          }

          const byteLength = Buffer.byteLength(f.content, 'utf8');
          if (byteLength > MAX_UPLOAD_FILE_BYTES) {
            sendApiError(
              res,
              400,
              'VALIDATION_ERROR',
              `File "${safePath}" exceeds maximum size of 200 KB.`,
            );
            return;
          }

          fileMap.set(safePath, {
            path: safePath,
            lines: f.content.split(/\r?\n/),
            byteLength,
          });
        }

        sourceRef = `upload:${String(fileMap.size)}-files`;
        initialFiles = fileMap;
      }

      const run = await db.reviewRun.create({
        data: {
          userId,
          sourceType: body.sourceType,
          sourceRef,
          status: 'queued',
        },
      });

      if (initialFiles) {
        stagedUploads.set(run.id, initialFiles);
      }

      void executeReviewRun({
        runId: run.id,
        userId,
        sourceType: body.sourceType,
        sourceRef,
        initialFiles: stagedUploads.get(run.id),
        db,
        env,
        githubClient,
        streamManager,
        dailyQuota,
        model,
      }).finally(() => {
        stagedUploads.delete(run.id);
      });

      res.status(201).json({ run });
    }),
  );

  router.get(
    '/',
    requireAuth,
    validateQuery(listRunsQuerySchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const query = res.locals['query'] as z.infer<typeof listRunsQuerySchema>;
      const rows = await db.reviewRun.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      });

      const hasMore = rows.length > query.limit;
      const runs = hasMore ? rows.slice(0, query.limit) : rows;
      const nextCursor = hasMore ? (runs[runs.length - 1]?.id ?? null) : null;

      res.status(200).json({ runs, nextCursor });
    }),
  );

  router.get(
    '/:id',
    requireAuth,
    validateParams(uuidParamSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const run = await db.reviewRun.findFirst({
        where: { id, userId },
        include: {
          runSteps: { orderBy: { seq: 'asc' } },
          findings: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!run) {
        sendApiError(res, 404, 'NOT_FOUND', 'Review run not found');
        return;
      }
      res.status(200).json({ run });
    }),
  );

  router.get(
    '/:id/steps',
    requireAuth,
    validateParams(uuidParamSchema),
    validateQuery(stepsPollingQuerySchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const query = res.locals['query'] as z.infer<typeof stepsPollingQuerySchema>;

      const run = await db.reviewRun.findFirst({
        where: { id, userId },
        select: { id: true, status: true },
      });
      if (!run) {
        sendApiError(res, 404, 'NOT_FOUND', 'Review run not found');
        return;
      }

      const steps = await db.runStep.findMany({
        where: { runId: run.id, seq: { gt: query.after } },
        orderBy: { seq: 'asc' },
      });

      res.status(200).json({ status: run.status, steps });
    }),
  );

  router.post(
    '/:id/post',
    requireAuth,
    validateParams(uuidParamSchema),
    validateBody(postRunSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const body = req.body as z.infer<typeof postRunSchema>;
      const result = await githubService.postApprovedFindings(userId, id, body.confirm);
      res.status(200).json(result);
    }),
  );

  router.get(
    '/:id/stream',
    requireAuth,
    validateParams(uuidParamSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const { id } = req.params as z.infer<typeof uuidParamSchema>;

      const run = await db.reviewRun.findFirst({
        where: { id, userId },
      });
      if (!run) {
        sendApiError(res, 404, 'NOT_FOUND', 'Review run not found');
        return;
      }

      const lastIdHeader = req.get('last-event-id');
      const queryAfter =
        typeof req.query['afterSeq'] === 'string' ? req.query['afterSeq'] : undefined;
      const afterSeq = Number.parseInt(lastIdHeader ?? queryAfter ?? '0', 10) || 0;

      req.setTimeout(0);
      res.setTimeout(0);
      req.socket.setNoDelay(true);

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write(': stream connected\n\n');

      let lastSentSeq = afterSeq;

      let unsubscribe: (() => void) | undefined;
      let heartbeat: NodeJS.Timeout | undefined;

      const cleanup = (): void => {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = undefined;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = undefined;
        }
      };

      const writeFrame = (frame: StreamFrame): void => {
        if (frame.type === 'step') {
          if (frame.step.seq <= lastSentSeq || res.writableEnded) {
            return;
          }
          lastSentSeq = frame.step.seq;
          res.write(`id: ${String(frame.step.seq)}\n`);
          res.write(`event: ${frame.step.kind}\n`);
          res.write(`data: ${JSON.stringify(frame.step)}\n\n`);
        } else if (frame.type === 'done') {
          if (!res.writableEnded) {
            res.write(`event: done\n`);
            res.write(`data: ${JSON.stringify({ status: frame.status })}\n\n`);
            res.end();
          }
          cleanup();
        } else {
          if (!res.writableEnded) {
            res.write(': server shutting down\n\n');
            res.end();
          }
          cleanup();
        }
      };

      unsubscribe = streamManager.subscribe(run.id, writeFrame);

      const existingSteps = await db.runStep.findMany({
        where: { runId: run.id },
        orderBy: { seq: 'asc' },
      });

      for (const step of existingSteps) {
        if (step.seq > lastSentSeq) {
          writeFrame({
            type: 'step',
            step: {
              seq: step.seq,
              kind: step.kind,
              payload: step.payload as Record<string, unknown>,
            },
          });
        }
      }

      if (run.status === 'completed' || run.status === 'failed') {
        writeFrame({ type: 'done', status: run.status });
        return;
      }

      heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(': ping\n\n');
        }
      }, 15_000);
      heartbeat.unref();

      req.on('close', () => {
        cleanup();
      });
    }),
  );

  return router;
}
