import type { NextFunction, Request, Response } from 'express';
import { CSRF_COOKIE_NAME } from '../lib/cookies.js';
import { timingSafeEqualStrings } from '../lib/crypto.js';
import { sendApiError } from './error.middleware.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Enforces double-submit CSRF cookie + X-CSRF-Token header and strict Origin check on mutations.
 */
export function createCsrfMiddleware(allowedOrigin: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const origin = req.get('origin');
    if (origin && origin !== allowedOrigin) {
      sendApiError(res, 403, 'CSRF_INVALID', 'Origin not allowed');
      return;
    }

    const cookieToken = (req.cookies as Record<string, unknown> | undefined)?.[CSRF_COOKIE_NAME];
    const headerToken = req.get('x-csrf-token');

    if (
      typeof cookieToken !== 'string' ||
      cookieToken.length === 0 ||
      typeof headerToken !== 'string' ||
      headerToken.length === 0 ||
      !timingSafeEqualStrings(cookieToken, headerToken)
    ) {
      sendApiError(res, 403, 'CSRF_INVALID', 'Invalid or missing CSRF token');
      return;
    }

    next();
  };
}
