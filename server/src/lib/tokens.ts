import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const VERIFICATION_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes

export interface AccessTokenPayload {
  sub: string;
  jti: string;
  type: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  fid: string;
  jti: string;
  type: 'refresh';
}

/**
 * Signs a short-lived (15 min) access JWT.
 */
export function signAccessToken(userId: string, jwtSecret: string): string {
  const payload: AccessTokenPayload = {
    sub: userId,
    jti: crypto.randomUUID(),
    type: 'access',
  };
  return jwt.sign(payload, jwtSecret, {
    algorithm: 'HS256',
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
  });
}

/**
 * Signs a 7-day refresh JWT tied to a rotation token ID and session family ID.
 */
export function signRefreshToken(
  userId: string,
  familyId: string,
  tokenId: string,
  jwtSecret: string,
): string {
  const payload: RefreshTokenPayload = {
    sub: userId,
    fid: familyId,
    jti: tokenId,
    type: 'refresh',
  };
  return jwt.sign(payload, jwtSecret, {
    algorithm: 'HS256',
    expiresIn: REFRESH_TOKEN_TTL_SECONDS,
  });
}

/**
 * Verifies an access JWT and returns its typed payload, or null on failure.
 */
export function verifyAccessToken(token: string, jwtSecret: string): AccessTokenPayload | null {
  try {
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    if (
      typeof decoded === 'object' &&
      decoded.type === 'access' &&
      typeof decoded.sub === 'string' &&
      typeof decoded.jti === 'string'
    ) {
      return { sub: decoded.sub, jti: decoded.jti, type: 'access' };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Verifies a refresh JWT and returns its typed payload, or null on failure.
 */
export function verifyRefreshToken(token: string, jwtSecret: string): RefreshTokenPayload | null {
  try {
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    if (
      typeof decoded === 'object' &&
      decoded.type === 'refresh' &&
      typeof decoded.sub === 'string' &&
      typeof decoded.fid === 'string' &&
      typeof decoded.jti === 'string'
    ) {
      return { sub: decoded.sub, fid: decoded.fid, jti: decoded.jti, type: 'refresh' };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Generates a cryptographically random opaque single-use token (256-bit base64url).
 */
export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}
