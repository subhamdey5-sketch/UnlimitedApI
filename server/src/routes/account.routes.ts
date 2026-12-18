import { Router } from 'express';
import { z } from 'zod';
import {
  ACCESS_COOKIE_NAME,
  clearAuthCookies,
  setCookieNoticeAck,
  type CookiePolicy,
} from '../lib/cookies.js';
import { verifyAccessToken } from '../lib/tokens.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';
import type { AccountService } from '../services/account.service.js';

const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Password confirmation is required').max(200),
});

export function createAccountRouter(
  accountService: AccountService,
  jwtSecret: string,
  cookiePolicy: CookiePolicy,
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);

  router.post(
    '/cookies/acknowledge',
    asyncHandler(async (req, res) => {
      setCookieNoticeAck(res, cookiePolicy);

      const cookies = req.cookies as Record<string, unknown> | undefined;
      const accessCookie = cookies?.[ACCESS_COOKIE_NAME];
      if (typeof accessCookie === 'string' && accessCookie.length > 0) {
        const payload = verifyAccessToken(accessCookie, jwtSecret);
        if (payload) {
          await accountService.recordEssentialCookieAcknowledgement(
            payload.sub,
            req.ip ?? 'unknown',
            req.get('user-agent') ?? 'unknown',
          );
        }
      }

      res.status(200).json({ acknowledged: true });
    }),
  );

  router.get(
    '/export',
    requireAuth,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const data = await accountService.exportUserData(userId);
      res.setHeader('Content-Disposition', 'attachment; filename="pr-review-copilot-export.json"');
      res.status(200).json(data);
    }),
  );

  router.delete(
    '/',
    requireAuth,
    validateBody(deleteAccountSchema),
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const body = req.body as z.infer<typeof deleteAccountSchema>;
      await accountService.deleteAccount(userId, body.password);
      clearAuthCookies(res, cookiePolicy);
      res.status(200).json({ message: 'Account and all associated data deleted.' });
    }),
  );

  return router;
}
