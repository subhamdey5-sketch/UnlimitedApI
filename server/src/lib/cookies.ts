import crypto from 'node:crypto';
import type { CookieOptions, Response } from 'express';
import type { CookieSameSite } from '../config/env.js';
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from './tokens.js';

export const ACCESS_COOKIE_NAME = 'pr_access';
export const REFRESH_COOKIE_NAME = 'pr_refresh';
export const CSRF_COOKIE_NAME = 'pr_csrf';
export const COOKIE_NOTICE_COOKIE_NAME = 'pr_cookie_ack';

export interface CookiePolicy {
  secure: boolean;
  sameSite: CookieSameSite;
  domain?: string;
}

function baseCookieOptions(policy: CookiePolicy, httpOnly: boolean): CookieOptions {
  const opts: CookieOptions = {
    httpOnly,
    secure: policy.secure || policy.sameSite === 'none',
    sameSite: policy.sameSite,
  };
  if (policy.domain) {
    opts.domain = policy.domain;
  }
  return opts;
}

/**
 * Sets httpOnly access and refresh cookies using the active deployment CookiePolicy.
 */
export function setAuthCookies(
  res: Response,
  accessToken: string,
  refreshToken: string,
  policy: CookiePolicy,
): void {
  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    ...baseCookieOptions(policy, true),
    path: '/',
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });

  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    ...baseCookieOptions(policy, true),
    path: '/api/auth',
    maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
  });
}

/**
 * Clears access and refresh cookies using matching path, domain, and security attributes.
 */
export function clearAuthCookies(res: Response, policy: CookiePolicy): void {
  res.clearCookie(ACCESS_COOKIE_NAME, {
    ...baseCookieOptions(policy, true),
    path: '/',
  });

  res.clearCookie(REFRESH_COOKIE_NAME, {
    ...baseCookieOptions(policy, true),
    path: '/api/auth',
  });
}

/**
 * Issues a fresh double-submit CSRF cookie (echoed in X-CSRF-Token on state-changing requests).
 */
export function issueCsrfCookie(res: Response, policy: CookiePolicy): string {
  const token = crypto.randomBytes(32).toString('base64url');
  res.cookie(CSRF_COOKIE_NAME, token, {
    ...baseCookieOptions(policy, false),
    path: '/',
    maxAge: 24 * 60 * 60 * 1000,
  });
  return token;
}

/**
 * Sets essential-cookie notice acknowledgement cookie.
 */
export function setCookieNoticeAck(res: Response, policy: CookiePolicy): void {
  res.cookie(COOKIE_NOTICE_COOKIE_NAME, '1', {
    ...baseCookieOptions(policy, true),
    path: '/',
    maxAge: 180 * 24 * 60 * 60 * 1000,
  });
}
