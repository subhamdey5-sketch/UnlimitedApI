import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../lib/prisma.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';

const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid run ID'),
});

export function createReviewsRouter(db: DbClient, jwtSecret: string): Router {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);

  router.get(
    '/',
    requireAuth,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const runs = await db.reviewRun.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          sourceType: true,
          sourceRef: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      res.status(200).json({ runs });
    }),
  );

  router.get(
    '/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const parsed = uuidParamSchema.safeParse(req.params);
      if (!parsed.success) {
        sendApiError(res, 400, 'VALIDATION_ERROR', 'Invalid review run ID');
        return;
      }
      const run = await db.reviewRun.findFirst({
        where: { id: parsed.data.id, userId },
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

  return router;
}
