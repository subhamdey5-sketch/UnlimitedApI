import type { BaseLlm } from '@google/adk';
import { Router } from 'express';
import { z } from 'zod';
import {
  type CtoStreamManager,
  executeCtoTurn,
  type CtoStreamFrame,
} from '../agent/ctoRunnerService.js';
import { CTO_WORKSTREAM_CATEGORIES } from '../agent/ctoTypes.js';
import { parseGitHubPrUrl } from '../agent/githubClient.js';
import { MAX_UPLOAD_FILES, validateUploadedFiles } from '../agent/uploadValidation.js';
import type { GitHubPrClient, WorkspaceFile } from '../agent/types.js';
import type { AppEnv } from '../config/env.js';
import type { DbClient } from '../lib/prisma.js';
import type { DailyGeminiQuota } from '../lib/quota.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import { createCtoPerUserLimiter } from '../middleware/rateLimit.middleware.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.middleware.js';
import { recordAuditLog } from '../services/audit.service.js';

const createCtoSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  prompt: z.string().trim().min(5, 'Prompt must be at least 5 characters').max(8000),
  sourceType: z.enum(['none', 'github_pr', 'upload']).default('none'),
  prUrl: z.string().trim().max(500).optional(),
  files: z
    .array(
      z.object({
        path: z.string().trim().min(1).max(260),
        content: z.string(),
      }),
    )
    .max(MAX_UPLOAD_FILES, `Maximum ${String(MAX_UPLOAD_FILES)} files allowed per upload`)
    .optional(),
});

const followUpMessageSchema = z.object({
  prompt: z.string().trim().min(1, 'Message cannot be empty').max(6000),
});

const updateWorkstreamSchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'done']),
});

const listSessionsQuerySchema = z.object({
  cursor: z.string().uuid('Cursor must be a valid UUID').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const eventsPollingQuerySchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
});

const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid identifier'),
});

const CATEGORY_ORDER = new Map<string, number>(
  CTO_WORKSTREAM_CATEGORIES.map((category, idx) => [category, idx]),
);

function sortWorkstreams<T extends { category: string }>(workstreams: T[]): T[] {
  return [...workstreams].sort(
    (a, b) => (CATEGORY_ORDER.get(a.category) ?? 99) - (CATEGORY_ORDER.get(b.category) ?? 99),
  );
}

function buildDefaultTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0] ?? 'AI CTO Plan';
  return firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
}

export interface CtoRouterDeps {
  db: DbClient;
  env: AppEnv;
  githubClient: GitHubPrClient;
  streamManager: CtoStreamManager;
  dailyQuota: DailyGeminiQuota;
  model?: string | BaseLlm;
}

/**
 * AI CTO Chatbot & 7-Workstream Orchestrator router under /api/cto.
 */
export function createCtoRouter({
  db,
  env,
  githubClient,
  streamManager,
  dailyQuota,
  model,
}: CtoRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth(env.JWT_SECRET);
  const ctoLimiter = createCtoPerUserLimiter();

  const stagedUploads = new Map<string, Map<string, WorkspaceFile>>();

  router.post(
    '/sessions',
    requireAuth,
    ctoLimiter,
    validateBody(createCtoSessionSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      dailyQuota.assertAvailable();

      const body = req.body as z.infer<typeof createCtoSessionSchema>;
      let sourceRef = '';
      let initialFiles: Map<string, WorkspaceFile> | undefined;

      if (body.sourceType === 'github_pr') {
        if (!body.prUrl) {
          sendApiError(
            res,
            400,
            'VALIDATION_ERROR',
            'prUrl is required when sourceType is github_pr.',
          );
          return;
        }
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
      } else if (body.sourceType === 'upload') {
        const validated = validateUploadedFiles(body.files ?? []);
        sourceRef = validated.sourceRef;
        initialFiles = validated.fileMap;
      }

      const title = body.title ?? buildDefaultTitle(body.prompt);
      const session = await db.ctoSession.create({
        data: {
          userId,
          title,
          goalPrompt: body.prompt,
          sourceType: body.sourceType,
          sourceRef,
          status: 'queued',
        },
      });

      const initialMessage = await db.ctoMessage.create({
        data: {
          sessionId: session.id,
          seq: 1,
          role: 'user',
          content: body.prompt,
        },
      });

      if (initialFiles) {
        stagedUploads.set(session.id, initialFiles);
      }

      await recordAuditLog(db, userId, 'cto_session_created');

      void executeCtoTurn({
        sessionId: session.id,
        userId,
        prompt: body.prompt,
        isFollowUp: false,
        sourceType: body.sourceType,
        sourceRef,
        initialFiles: stagedUploads.get(session.id),
        db,
        env,
        githubClient,
        streamManager,
        dailyQuota,
        model,
      });

      res.status(201).json({
        session: {
          ...session,
          messages: [initialMessage],
          workstreams: [],
        },
      });
    }),
  );

  router.get(
    '/sessions',
    requireAuth,
    validateQuery(listSessionsQuerySchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const query = res.locals['query'] as z.infer<typeof listSessionsQuerySchema>;
      const rows = await db.ctoSession.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      });

      const hasMore = rows.length > query.limit;
      const sessions = hasMore ? rows.slice(0, query.limit) : rows;
      const nextCursor = hasMore ? (sessions[sessions.length - 1]?.id ?? null) : null;

      res.status(200).json({ sessions, nextCursor });
    }),
  );

  router.get(
    '/sessions/:id',
    requireAuth,
    validateParams(uuidParamSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const session = await db.ctoSession.findFirst({
        where: { id, userId },
        include: {
          messages: { orderBy: { seq: 'asc' } },
          workstreams: true,
        },
      });
      if (!session) {
        sendApiError(res, 404, 'NOT_FOUND', 'CTO session not found');
        return;
      }

      res.status(200).json({
        session: {
          ...session,
          workstreams: sortWorkstreams(session.workstreams),
        },
      });
    }),
  );

  router.post(
    '/sessions/:id/messages',
    requireAuth,
    ctoLimiter,
    validateParams(uuidParamSchema),
    validateBody(followUpMessageSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      dailyQuota.assertAvailable();

      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const body = req.body as z.infer<typeof followUpMessageSchema>;

      const session = await db.ctoSession.findFirst({
        where: { id, userId },
        include: { messages: { orderBy: { seq: 'asc' } } },
      });
      if (!session) {
        sendApiError(res, 404, 'NOT_FOUND', 'CTO session not found');
        return;
      }

      if (session.status === 'running' || session.status === 'queued') {
        sendApiError(
          res,
          409,
          'CONFLICT',
          'The AI CTO is still processing the current turn. Please wait for it to finish.',
        );
        return;
      }

      const nextSeq = (session.messages[session.messages.length - 1]?.seq ?? 0) + 1;
      const userMessage = await db.ctoMessage.create({
        data: {
          sessionId: session.id,
          seq: nextSeq,
          role: 'user',
          content: body.prompt,
        },
      });

      await db.ctoSession.updateMany({
        where: { id: session.id, userId },
        data: { status: 'queued' },
      });

      streamManager.publish(session.id, {
        type: 'message',
        message: {
          id: userMessage.id,
          sessionId: userMessage.sessionId,
          seq: userMessage.seq,
          role: 'user',
          content: userMessage.content,
          payload: userMessage.payload,
          createdAt: userMessage.createdAt,
          updatedAt: userMessage.updatedAt,
        },
      });

      const sourceType =
        session.sourceType === 'github_pr' || session.sourceType === 'upload'
          ? session.sourceType
          : 'none';

      void executeCtoTurn({
        sessionId: session.id,
        userId,
        prompt: body.prompt,
        isFollowUp: true,
        sourceType,
        sourceRef: session.sourceRef,
        initialFiles: stagedUploads.get(session.id),
        db,
        env,
        githubClient,
        streamManager,
        dailyQuota,
        model,
      });

      res.status(202).json({
        status: 'queued',
        userMessage,
      });
    }),
  );

  router.get(
    '/sessions/:id/events',
    requireAuth,
    validateParams(uuidParamSchema),
    validateQuery(eventsPollingQuerySchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const query = res.locals['query'] as z.infer<typeof eventsPollingQuerySchema>;

      const session = await db.ctoSession.findFirst({
        where: { id, userId },
        select: { id: true, status: true },
      });
      if (!session) {
        sendApiError(res, 404, 'NOT_FOUND', 'CTO session not found');
        return;
      }

      const [messages, workstreams] = await Promise.all([
        db.ctoMessage.findMany({
          where: { sessionId: session.id, seq: { gt: query.after } },
          orderBy: { seq: 'asc' },
        }),
        db.ctoWorkstream.findMany({
          where: { sessionId: session.id },
        }),
      ]);

      res.status(200).json({
        status: session.status,
        messages,
        workstreams: sortWorkstreams(workstreams),
      });
    }),
  );

  router.get(
    '/sessions/:id/stream',
    requireAuth,
    validateParams(uuidParamSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const session = await db.ctoSession.findFirst({
        where: { id, userId },
      });
      if (!session) {
        sendApiError(res, 404, 'NOT_FOUND', 'CTO session not found');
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

      const writeFrame = (frame: CtoStreamFrame): void => {
        if (frame.type === 'message') {
          if (frame.message.seq <= lastSentSeq || res.writableEnded) {
            return;
          }
          lastSentSeq = frame.message.seq;
          res.write(`id: ${String(frame.message.seq)}\n`);
          res.write(`event: message\n`);
          res.write(`data: ${JSON.stringify(frame.message)}\n\n`);
        } else if (frame.type === 'workstream') {
          if (!res.writableEnded) {
            res.write(`event: workstream\n`);
            res.write(`data: ${JSON.stringify(frame.workstream)}\n\n`);
          }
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

      unsubscribe = streamManager.subscribe(session.id, writeFrame);

      const [existingMessages, existingWorkstreams] = await Promise.all([
        db.ctoMessage.findMany({
          where: { sessionId: session.id },
          orderBy: { seq: 'asc' },
        }),
        db.ctoWorkstream.findMany({
          where: { sessionId: session.id },
        }),
      ]);

      for (const msg of existingMessages) {
        if (msg.seq > lastSentSeq) {
          writeFrame({
            type: 'message',
            message: {
              id: msg.id,
              sessionId: msg.sessionId,
              seq: msg.seq,
              role: msg.role,
              content: msg.content,
              payload: msg.payload,
              createdAt: msg.createdAt,
              updatedAt: msg.updatedAt,
            },
          });
        }
      }

      for (const ws of sortWorkstreams(existingWorkstreams)) {
        writeFrame({
          type: 'workstream',
          workstream: {
            id: ws.id,
            sessionId: ws.sessionId,
            category: ws.category,
            title: ws.title,
            summary: ws.summary,
            tasks: ws.tasks as never,
            dependencies: ws.dependencies as string[],
            risks: ws.risks as string[],
            status: ws.status,
            createdAt: ws.createdAt,
            updatedAt: ws.updatedAt,
          },
        });
      }

      if (session.status === 'completed' || session.status === 'failed') {
        writeFrame({ type: 'done', status: session.status });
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

  router.patch(
    '/workstreams/:id',
    requireAuth,
    validateParams(uuidParamSchema),
    validateBody(updateWorkstreamSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const body = req.body as z.infer<typeof updateWorkstreamSchema>;

      const existing = await db.ctoWorkstream.findFirst({
        where: {
          id,
          session: { userId },
        },
      });
      if (!existing) {
        sendApiError(res, 404, 'NOT_FOUND', 'CTO workstream not found');
        return;
      }

      const updated = await db.ctoWorkstream.update({
        where: { id: existing.id },
        data: { status: body.status },
      });

      await recordAuditLog(db, userId, `cto_workstream_${body.status}`);

      res.status(200).json({ workstream: updated });
    }),
  );

  return router;
}
