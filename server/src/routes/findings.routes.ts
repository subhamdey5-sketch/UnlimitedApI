import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../lib/prisma.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import { validateBody, validateParams } from '../middleware/validate.middleware.js';

const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid finding ID'),
});

const patchFindingSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  explanation: z.string().trim().min(1).max(2000).optional(),
});

export function createFindingsRouter(db: DbClient, jwtSecret: string): Router {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);

  router.patch(
    '/:id',
    requireAuth,
    validateParams(uuidParamSchema),
    validateBody(patchFindingSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const { id } = req.params as z.infer<typeof uuidParamSchema>;
      const body = req.body as z.infer<typeof patchFindingSchema>;

      const finding = await db.finding.findFirst({
        where: {
          id,
          run: { userId },
        },
      });

      if (!finding) {
        sendApiError(res, 404, 'NOT_FOUND', 'Finding not found');
        return;
      }

      if (finding.status === 'posted') {
        sendApiError(res, 409, 'CONFLICT', 'Posted findings cannot be modified.');
        return;
      }

      if (body.status === 'approved' && !finding.verified) {
        sendApiError(
          res,
          400,
          'UNVERIFIED_FINDING',
          'Unverified findings cannot be approved for GitHub posting.',
        );
        return;
      }

      const updated = await db.$transaction(async (tx) => {
        const next = await tx.finding.update({
          where: { id: finding.id },
          data: {
            status: body.status,
            explanation: body.explanation ?? finding.explanation,
          },
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: body.status === 'approved' ? 'finding_approved' : 'finding_rejected',
          },
        });

        return next;
      });

      res.status(200).json({ finding: updated });
    }),
  );

  return router;
}
