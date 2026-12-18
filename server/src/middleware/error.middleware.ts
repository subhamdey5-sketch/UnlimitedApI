import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'INSUFFICIENT_GITHUB_SCOPES'
  | 'GITHUB_TOKEN_REQUIRED'
  | 'UNVERIFIED_FINDING'
  | 'NO_APPROVED_FINDINGS'
  | 'INVALID_TOKEN'
  | 'UNAUTHORIZED'
  | 'INVALID_CREDENTIALS'
  | 'CSRF_INVALID'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'DAILY_GEMINI_QUOTA_EXCEEDED'
  | 'UPSTREAM_GITHUB_ERROR'
  | 'INTERNAL_ERROR';

export interface ApiErrorDetail {
  path: string;
  message: string;
}

function defaultCodeForStatus(statusCode: number): ApiErrorCode {
  switch (statusCode) {
    case 400:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'CSRF_INVALID';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 429:
      return 'RATE_LIMITED';
    case 502:
      return 'UPSTREAM_GITHUB_ERROR';
    default:
      return 'INTERNAL_ERROR';
  }
}

export function sendApiError(
  res: Response,
  statusCode: number,
  code: ApiErrorCode,
  message: string,
  details?: ApiErrorDetail[],
): void {
  res.status(statusCode).json({
    error: details && details.length > 0 ? { code, message, details } : { code, message },
  });
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorCode;
  public readonly retryAfterSeconds?: number;
  public readonly details?: ApiErrorDetail[];

  constructor(
    statusCode: number,
    message: string,
    code?: ApiErrorCode,
    options?: { retryAfterSeconds?: number; details?: ApiErrorDetail[] },
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code ?? defaultCodeForStatus(statusCode);
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.details = options?.details;
    this.name = 'HttpError';
  }
}

export function notFoundHandler(_req: Request, res: Response): void {
  sendApiError(res, 404, 'NOT_FOUND', 'Not found');
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof HttpError) {
    if (typeof err.retryAfterSeconds === 'number') {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(err.retryAfterSeconds))));
    }
    sendApiError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.too.large'
  ) {
    sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request payload too large');
    return;
  }

  if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: unknown }).status === 400
  ) {
    sendApiError(res, 400, 'VALIDATION_ERROR', 'Malformed JSON body');
    return;
  }

  sendApiError(res, 500, 'INTERNAL_ERROR', 'Internal server error');
}
