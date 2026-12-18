import type { NextFunction, Request, Response } from 'express';
import { ACCESS_COOKIE_NAME } from '../lib/cookies.js';
import { verifyAccessToken } from '../lib/tokens.js';
import { sendApiError } from './error.middleware.js';

export interface AuthenticatedUser {
  id: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    authUser?: AuthenticatedUser;
  }
}

/**
 * Requires a valid access JWT in the httpOnly cookie and attaches req.authUser.
 */
export function createRequireAuth(jwtSecret: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const token = cookies?.[ACCESS_COOKIE_NAME];
    if (typeof token !== 'string' || token.length === 0) {
      sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
      return;
    }

    const payload = verifyAccessToken(token, jwtSecret);
    if (!payload) {
      sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required');
      return;
    }

    req.authUser = { id: payload.sub };
    next();
  };
}
