import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { sendApiError } from './error.middleware.js';

function formatIssues(issues: Array<{ path: (string | number)[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

/**
 * Validates req.body against a Zod schema and replaces req.body with parsed data.
 */
export function validateBody(schema: ZodTypeAny) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      sendApiError(
        res,
        400,
        'VALIDATION_ERROR',
        'Validation failed',
        formatIssues(parsed.error.issues),
      );
      return;
    }
    req.body = parsed.data as unknown;
    next();
  };
}

/**
 * Validates req.query against a Zod schema and attaches parsed data on res.locals.query.
 */
export function validateQuery(schema: ZodTypeAny) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      sendApiError(
        res,
        400,
        'VALIDATION_ERROR',
        'Invalid query parameters',
        formatIssues(parsed.error.issues),
      );
      return;
    }
    res.locals['query'] = parsed.data as unknown;
    next();
  };
}

/**
 * Validates req.params against a Zod schema.
 */
export function validateParams(schema: ZodTypeAny) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      sendApiError(
        res,
        400,
        'VALIDATION_ERROR',
        'Invalid path parameters',
        formatIssues(parsed.error.issues),
      );
      return;
    }
    next();
  };
}
