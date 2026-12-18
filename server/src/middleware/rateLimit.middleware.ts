import rateLimit from 'express-rate-limit';
import type { Request, Response } from 'express';
import { sendApiError } from './error.middleware.js';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

function rateLimitHandler(retryAfterSeconds: number, message: string) {
  return (_req: Request, res: Response): void => {
    res.setHeader('Retry-After', String(retryAfterSeconds));
    sendApiError(res, 429, 'RATE_LIMITED', message);
  };
}

/**
 * Limits login attempts to 5 per 15 minutes per IP address.
 */
export function createLoginIpLimiter() {
  return rateLimit({
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: rateLimitHandler(900, 'Too many login attempts. Please try again in 15 minutes.'),
  });
}

/**
 * Limits login attempts to 5 per 15 minutes per normalized email address.
 */
export function createLoginEmailLimiter() {
  return rateLimit({
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req: Request): string => {
      const body = req.body as { email?: unknown } | undefined;
      if (typeof body?.email === 'string' && body.email.trim().length > 0) {
        return `email:${body.email.trim().toLowerCase()}`;
      }
      return `ip:${req.ip ?? 'unknown'}`;
    },
    handler: rateLimitHandler(900, 'Too many login attempts. Please try again in 15 minutes.'),
  });
}

/**
 * General rate limit for sensitive auth endpoints (signup, password reset, email verify).
 */
export function createAuthGeneralLimiter() {
  return rateLimit({
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: rateLimitHandler(900, 'Too many requests. Please try again later.'),
  });
}

/**
 * Limits review runs to 10 runs per hour per authenticated user.
 */
export function createRunsPerUserLimiter() {
  return rateLimit({
    windowMs: ONE_HOUR_MS,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req: Request): string => {
      if (req.authUser?.id) {
        return `user:${req.authUser.id}`;
      }
      return `ip:${req.ip ?? 'unknown'}`;
    },
    handler: rateLimitHandler(3600, 'Rate limit exceeded: maximum 10 review runs per hour.'),
  });
}

/**
 * Limits AI CTO orchestration turns to 30 per hour per authenticated user.
 */
export function createCtoPerUserLimiter() {
  return rateLimit({
    windowMs: ONE_HOUR_MS,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req: Request): string => {
      if (req.authUser?.id) {
        return `cto:user:${req.authUser.id}`;
      }
      return `cto:ip:${req.ip ?? 'unknown'}`;
    },
    handler: rateLimitHandler(3600, 'Rate limit exceeded: maximum 30 AI CTO turns per hour.'),
  });
}
