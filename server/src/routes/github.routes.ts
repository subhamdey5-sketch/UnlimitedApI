import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';
import type { GitHubService } from '../services/github.service.js';

const saveTokenSchema = z.object({
  token: z.string().trim().min(10, 'GitHub token is too short').max(500),
});

export function createGitHubRouter(githubService: GitHubService, jwtSecret: string): Router {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);

  router.get(
    '/repos',
    requireAuth,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const result = await githubService.listConnectedRepos(userId);
      res.status(200).json(result);
    }),
  );

  router.post(
    '/token',
    requireAuth,
    validateBody(saveTokenSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }

      const body = req.body as z.infer<typeof saveTokenSchema>;
      const credential = await githubService.saveToken(userId, body.token);
      res.status(201).json({ credential });
    }),
  );

  return router;
}
