import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import {
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  issueCsrfCookie,
  setAuthCookies,
  type CookiePolicy,
} from '../lib/cookies.js';
import { timingSafeEqualStrings } from '../lib/crypto.js';
import { createRequireAuth } from '../middleware/auth.middleware.js';
import { asyncHandler, sendApiError } from '../middleware/error.middleware.js';
import {
  createAuthGeneralLimiter,
  createLoginEmailLimiter,
  createLoginIpLimiter,
} from '../middleware/rateLimit.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';
import type { AuthService } from '../services/auth.service.js';

const OAUTH_STATE_COOKIE_NAME = 'pr_oauth_state';

export interface GoogleOAuthUserProfile {
  email: string;
  emailVerified: boolean;
}

export type GoogleCodeExchanger = (params: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}) => Promise<GoogleOAuthUserProfile>;

async function defaultExchangeGoogleCode(params: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): Promise<GoogleOAuthUserProfile> {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  if (!tokenRes.ok) {
    throw new Error('Failed to exchange Google authorization code');
  }

  const tokenData = (await tokenRes.json()) as { access_token?: unknown };
  if (typeof tokenData.access_token !== 'string' || tokenData.access_token.length === 0) {
    throw new Error('Google token response missing access_token');
  }

  const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });

  if (!userInfoRes.ok) {
    throw new Error('Failed to fetch Google user profile');
  }

  const profile = (await userInfoRes.json()) as {
    email?: unknown;
    email_verified?: unknown;
  };
  if (typeof profile.email !== 'string' || profile.email.length === 0) {
    throw new Error('Google profile did not include an email address');
  }

  return {
    email: profile.email,
    emailVerified: profile.email_verified === true,
  };
}

function resolveGoogleRedirectUri(req: Request, env?: AppEnv): string {
  if (env?.GOOGLE_CALLBACK_URL) {
    return env.GOOGLE_CALLBACK_URL;
  }
  const clientOrigin = env?.CLIENT_ORIGIN;
  if (clientOrigin) {
    return `${clientOrigin.replace(/\/+$/, '')}/api/auth/google/callback`;
  }
  return `${req.protocol}://${req.get('host') ?? 'localhost:4000'}/api/auth/google/callback`;
}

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

export interface AuthRouterOptions {
  env?: AppEnv;
  exchangeGoogleCode?: GoogleCodeExchanger;
}

export function createAuthRouter(
  authService: AuthService,
  jwtSecret: string,
  cookiePolicy: CookiePolicy,
  options: AuthRouterOptions = {},
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);
  const loginIpLimiter = createLoginIpLimiter();
  const loginEmailLimiter = createLoginEmailLimiter();
  const generalLimiter = createAuthGeneralLimiter();
  const exchangeGoogleCode = options.exchangeGoogleCode ?? defaultExchangeGoogleCode;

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

  router.get('/google', (req, res) => {
    const env = options.env;
    const clientOrigin = env?.CLIENT_ORIGIN.replace(/\/+$/, '') ?? 'http://localhost:5173';
    const clientId = env?.GOOGLE_CLIENT_ID;
    const clientSecret = env?.GOOGLE_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      res.redirect(
        302,
        `${clientOrigin}/login?oauth_error=${encodeURIComponent('Google Sign-In is not configured on the server yet.')}`,
      );
      return;
    }

    const state = crypto.randomBytes(24).toString('hex');
    res.cookie(OAUTH_STATE_COOKIE_NAME, state, {
      httpOnly: true,
      secure: cookiePolicy.secure,
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: 10 * 60 * 1000,
    });

    const redirectUri = resolveGoogleRedirectUri(req, env);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });

    res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  router.get(
    '/google/callback',
    asyncHandler(async (req, res) => {
      const env = options.env;
      const clientOrigin = env?.CLIENT_ORIGIN.replace(/\/+$/, '') ?? 'http://localhost:5173';
      const redirectError = (message: string): void => {
        res.clearCookie(OAUTH_STATE_COOKIE_NAME, {
          httpOnly: true,
          secure: cookiePolicy.secure,
          sameSite: 'lax',
          path: '/api/auth',
        });
        res.redirect(302, `${clientOrigin}/login?oauth_error=${encodeURIComponent(message)}`);
      };

      const clientId = env?.GOOGLE_CLIENT_ID;
      const clientSecret = env?.GOOGLE_CLIENT_SECRET;
      if (!clientId || !clientSecret) {
        redirectError('Google Sign-In is not configured on the server.');
        return;
      }

      const rawError = req.query['error'];
      if (typeof rawError === 'string' && rawError.length > 0) {
        redirectError('Google sign-in was cancelled.');
        return;
      }

      const code = req.query['code'];
      const state = req.query['state'];
      const cookies = req.cookies as Record<string, unknown> | undefined;
      const expectedState = cookies?.[OAUTH_STATE_COOKIE_NAME];

      if (
        typeof code !== 'string' ||
        code.length === 0 ||
        typeof state !== 'string' ||
        typeof expectedState !== 'string' ||
        !timingSafeEqualStrings(state, expectedState)
      ) {
        redirectError('Invalid Google OAuth state. Please try again.');
        return;
      }

      res.clearCookie(OAUTH_STATE_COOKIE_NAME, {
        httpOnly: true,
        secure: cookiePolicy.secure,
        sameSite: 'lax',
        path: '/api/auth',
      });

      try {
        const redirectUri = resolveGoogleRedirectUri(req, env);
        const profile = await exchangeGoogleCode({
          code,
          redirectUri,
          clientId,
          clientSecret,
        });

        if (!profile.emailVerified) {
          redirectError('Your Google email must be verified before signing in.');
          return;
        }

        const session = await authService.loginOrSignupWithGoogle({
          email: profile.email,
          ipAddress: req.ip ?? 'unknown',
          userAgent: req.get('user-agent') ?? 'unknown',
        });

        setAuthCookies(res, session.accessToken, session.refreshToken, cookiePolicy);
        issueCsrfCookie(res, cookiePolicy);
        res.redirect(302, `${clientOrigin}/dashboard`);
      } catch {
        redirectError('Could not complete Google sign-in. Please try again.');
      }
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
