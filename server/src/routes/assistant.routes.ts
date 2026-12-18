import type { BaseLlm } from '@google/adk';
import { Router } from 'express';
import { z } from 'zod';
import { runAssistantChat } from '../agent/assistantAgent.js';
import type { AppEnv } from '../config/env.js';
import type { DailyGeminiQuota } from '../lib/quota.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler } from '../middleware/error.middleware.js';
import { createCtoPerUserLimiter } from '../middleware/rateLimit.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';

const assistantChatSchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(1500),
  currentPath: z.string().trim().max(200).optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().trim().min(1).max(1500),
      }),
    )
    .max(10)
    .optional(),
});

export interface CreateAssistantRouterDeps {
  env: AppEnv;
  dailyQuota: DailyGeminiQuota;
  model?: string | BaseLlm;
}

export function createAssistantRouter({
  env,
  dailyQuota,
  model,
}: CreateAssistantRouterDeps): Router {
  const router = Router();
  const auth = createRequireAuth(env.JWT_SECRET);
  const assistantLimiter = createCtoPerUserLimiter();

  router.post(
    '/chat',
    auth,
    assistantLimiter,
    validateBody(assistantChatSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      dailyQuota.assertAvailable();
      dailyQuota.recordCalls(1);

      const body = req.body as z.infer<typeof assistantChatSchema>;
      const result = await runAssistantChat({
        userId,
        message: body.message,
        currentPath: body.currentPath,
        history: body.history,
        model: model ?? env.GEMINI_MODEL,
      });

      res.status(200).json(result);
    }),
  );

  return router;
}
