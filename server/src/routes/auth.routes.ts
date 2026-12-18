import { Router } from 'express';
import { z } from 'zod';
import {
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  issueCsrfCookie,
  setAuthCookies,
  type CookiePolicy,
} from '../lib/cookies.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import {
  createAuthGeneralLimiter,
  createLoginEmailLimiter,
  createLoginIpLimiter,
} from '../middleware/rateLimit.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';
import type { AuthService } from '../services/auth.service.js';

const signupSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(254),
  password: z.string().min(12, 'Password must be at least 12 characters').max(200),
  termsAccepted: z.literal(true, {
    errorMap: () => ({ message: 'You must agree to the Terms.' }),
  }),
  privacyAccepted: z.literal(true, {
    errorMap: () => ({ message: 'You must read and accept the Privacy Policy.' }),
  }),
});

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(254),
  password: z.string().min(1, 'Password is required').max(200),
});

const tokenSchema = z.object({
  token: z.string().trim().min(1, 'Token is required').max(512),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(254),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'Token is required').max(512),
  password: z.string().min(12, 'Password must be at least 12 characters').max(200),
});

export function createAuthRouter(
  authService: AuthService,
  jwtSecret: string,
  cookiePolicy: CookiePolicy,
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);
  const loginIpLimiter = createLoginIpLimiter();
  const loginEmailLimiter = createLoginEmailLimiter();
  const generalLimiter = createAuthGeneralLimiter();

  router.get('/csrf', (_req, res) => {
    const csrfToken = issueCsrfCookie(res, cookiePolicy);
    res.status(200).json({ csrfToken });
  });

  router.post(
    '/signup',
    generalLimiter,
    validateBody(signupSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof signupSchema>;
      const result = await authService.signup({
        email: body.email,
        password: body.password,
        termsAccepted: body.termsAccepted,
        privacyAccepted: body.privacyAccepted,
        ipAddress: req.ip ?? 'unknown',
        userAgent: req.get('user-agent') ?? 'unknown',
      });
      res.status(202).json(result);
    }),
  );

  router.post(
    '/verify-email',
    generalLimiter,
    validateBody(tokenSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof tokenSchema>;
      const result = await authService.verifyEmail(body.token);
      res.status(200).json(result);
    }),
  );

  router.post(
    '/request-verification',
    requireAuth,
    generalLimiter,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const result = await authService.requestVerificationEmail(userId);
      res.status(202).json(result);
    }),
  );

  router.post(
    '/login',
    loginIpLimiter,
    loginEmailLimiter,
    validateBody(loginSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof loginSchema>;
      const session = await authService.login({
        email: body.email,
        password: body.password,
      });
      setAuthCookies(res, session.accessToken, session.refreshToken, cookiePolicy);
      const csrfToken = issueCsrfCookie(res, cookiePolicy);
      res.status(200).json({ user: session.user, csrfToken });
    }),
  );

  router.post(
    '/refresh',
    asyncHandler(async (req, res) => {
      try {
        const cookies = req.cookies as Record<string, unknown> | undefined;
        const rawRefresh = cookies?.[REFRESH_COOKIE_NAME];
        const session = await authService.refreshSession(
          typeof rawRefresh === 'string' ? rawRefresh : undefined,
        );
        setAuthCookies(res, session.accessToken, session.refreshToken, cookiePolicy);
        const csrfToken = issueCsrfCookie(res, cookiePolicy);
        res.status(200).json({ user: session.user, csrfToken });
      } catch (err) {
        clearAuthCookies(res, cookiePolicy);
        throw err;
      }
    }),
  );

  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      const cookies = req.cookies as Record<string, unknown> | undefined;
      const rawRefresh = cookies?.[REFRESH_COOKIE_NAME];
      await authService.logout(typeof rawRefresh === 'string' ? rawRefresh : undefined);
      clearAuthCookies(res, cookiePolicy);
      res.status(200).json({ message: 'Logged out' });
    }),
  );

  router.post(
    '/logout-all',
    requireAuth,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      await authService.logoutAll(userId);
      clearAuthCookies(res, cookiePolicy);
      res.status(200).json({ message: 'Logged out from all sessions' });
    }),
  );

  router.post(
    '/forgot-password',
    generalLimiter,
    validateBody(forgotPasswordSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof forgotPasswordSchema>;
      const result = await authService.requestPasswordReset(body.email);
      res.status(202).json(result);
    }),
  );

  router.post(
    '/reset-password',
    generalLimiter,
    validateBody(resetPasswordSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof resetPasswordSchema>;
      const result = await authService.resetPassword(body.token, body.password);
      res.status(200).json(result);
    }),
  );

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const userId = req.authUser?.id;
      if (!userId) {
        sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      const user = await authService.getMe(userId);
      res.status(200).json({ user });
    }),
  );

  return router;
}
