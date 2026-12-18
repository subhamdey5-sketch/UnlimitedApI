import crypto from 'node:crypto';
import type { AppEnv } from '../config/env.js';
import { hmacSha256 } from '../lib/crypto.js';
import {
  hashPassword,
  validatePasswordStrength,
  verifyPasswordConstantTime,
} from '../lib/password.js';
import type { DbClient } from '../lib/prisma.js';
import {
  REFRESH_TOKEN_TTL_SECONDS,
  VERIFICATION_TOKEN_TTL_MS,
  generateOpaqueToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../lib/tokens.js';
import { HttpError } from '../middleware/error.middleware.js';
import { createAuthEmailDispatcher } from '../lib/mailer.js';
import { recordAuditLog } from './audit.service.js';

export const TERMS_VERSION = '2026-12-18';
export const PRIVACY_VERSION = '2026-12-18';
export const COOKIES_VERSION = '2026-12-18';

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

export interface TokenDispatchPayload {
  email: string;
  purpose: 'email_verification' | 'password_reset';
  token: string;
  expiresAt: Date;
}

export type TokenDispatcher = (payload: TokenDispatchPayload) => void | Promise<void>;

export interface AuthServiceDeps {
  db: DbClient;
  env: AppEnv;
  onTokenGenerated?: TokenDispatcher;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class AuthService {
  private readonly db: DbClient;
  private readonly env: AppEnv;
  private readonly onTokenGenerated: TokenDispatcher;

  constructor(deps: AuthServiceDeps) {
    this.db = deps.db;
    this.env = deps.env;
    this.onTokenGenerated = deps.onTokenGenerated ?? createAuthEmailDispatcher(deps.env);
  }

  async signup(input: {
    email: string;
    password: string;
    termsAccepted: boolean;
    privacyAccepted: boolean;
    ipAddress: string;
    userAgent: string;
  }): Promise<{ message: string }> {
    if (!input.termsAccepted || !input.privacyAccepted) {
      throw new HttpError(
        400,
        'You must accept both the Terms and Privacy Policy.',
        'VALIDATION_ERROR',
      );
    }

    const strength = validatePasswordStrength(input.password);
    if (!strength.valid) {
      throw new HttpError(
        400,
        strength.reason ?? 'Password does not meet security requirements.',
        'VALIDATION_ERROR',
      );
    }

    const email = normalizeEmail(input.email);
    const existing = await this.db.user.findUnique({ where: { email } });

    // Always hash password to keep response timing uniform and avoid email enumeration.
    const passwordHash = await hashPassword(input.password);

    if (!existing) {
      const rawToken = generateOpaqueToken();
      const tokenHash = hmacSha256(rawToken, this.env.TOKEN_HASH_SECRET);
      const expiresAt = new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);
      const ipHash = hmacSha256(input.ipAddress, this.env.TOKEN_HASH_SECRET);
      const userAgent = input.userAgent.slice(0, 512);

      const createdUser = await this.db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            passwordHash,
            emailVerified: false,
          },
        });

        await tx.consent.createMany({
          data: [
            {
              userId: user.id,
              type: 'terms',
              version: TERMS_VERSION,
              ipHash,
              userAgent,
            },
            {
              userId: user.id,
              type: 'privacy',
              version: PRIVACY_VERSION,
              ipHash,
              userAgent,
            },
          ],
        });

        await tx.verificationToken.create({
          data: {
            userId: user.id,
            purpose: 'email_verification',
            tokenHash,
            expiresAt,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: 'account_signup',
          },
        });

        return user;
      });

      await this.onTokenGenerated({
        email: createdUser.email,
        purpose: 'email_verification',
        token: rawToken,
        expiresAt,
      });
    }

    return {
      message:
        'If this email is eligible, a verification link has been sent. Tokens expire in 30 minutes.',
    };
  }

  /**
   * Authenticates or creates an account via verified Google OAuth profile and issues session tokens.
   */
  async loginOrSignupWithGoogle(input: {
    email: string;
    ipAddress: string;
    userAgent: string;
  }): Promise<SessionTokens> {
    const email = normalizeEmail(input.email);
    const now = new Date();
    const existing = await this.db.user.findUnique({ where: { email } });

    const familyId = crypto.randomUUID();
    const tokenId = crypto.randomUUID();
    const ipHash = hmacSha256(input.ipAddress, this.env.TOKEN_HASH_SECRET);
    const userAgent = input.userAgent.slice(0, 512);

    const passwordHash = existing ? undefined : await hashPassword(generateOpaqueToken());

    const { user, refreshToken } = await this.db.$transaction(async (tx) => {
      let targetUser = existing;
      let auditAction: 'google_oauth_login' | 'google_oauth_signup' = 'google_oauth_login';

      if (!targetUser) {
        targetUser = await tx.user.create({
          data: {
            email,
            passwordHash: passwordHash ?? '',
            emailVerified: true,
          },
        });
        auditAction = 'google_oauth_signup';

        await tx.consent.createMany({
          data: [
            {
              userId: targetUser.id,
              type: 'terms',
              version: TERMS_VERSION,
              ipHash,
              userAgent,
            },
            {
              userId: targetUser.id,
              type: 'privacy',
              version: PRIVACY_VERSION,
              ipHash,
              userAgent,
            },
          ],
        });
      } else {
        targetUser = await tx.user.update({
          where: { id: targetUser.id },
          data: {
            emailVerified: true,
            failedLogins: 0,
            lockedUntil: null,
          },
        });
      }

      const rawRefreshToken = signRefreshToken(
        targetUser.id,
        familyId,
        tokenId,
        this.env.JWT_SECRET,
      );
      const refreshTokenHash = hmacSha256(rawRefreshToken, this.env.TOKEN_HASH_SECRET);
      const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);

      await tx.refreshToken.create({
        data: {
          id: tokenId,
          userId: targetUser.id,
          familyId,
          tokenHash: refreshTokenHash,
          expiresAt: refreshExpiresAt,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: targetUser.id,
          action: auditAction,
        },
      });

      return { user: targetUser, refreshToken: rawRefreshToken };
    });

    const accessToken = signAccessToken(user.id, this.env.JWT_SECRET);
    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
      },
    };
  }

  async verifyEmail(rawToken: string): Promise<{ message: string }> {
    const tokenHash = hmacSha256(rawToken, this.env.TOKEN_HASH_SECRET);
    const now = new Date();

    const record = await this.db.verificationToken.findUnique({
      where: { tokenHash },
    });

    if (
      !record ||
      record.purpose !== 'email_verification' ||
      record.usedAt !== null ||
      record.expiresAt <= now
    ) {
      throw new HttpError(400, 'Verification link is invalid or has expired.', 'INVALID_TOKEN');
    }

    await this.db.$transaction(async (tx) => {
      await tx.verificationToken.update({
        where: { id: record.id },
        data: { usedAt: now },
      });

      await tx.user.update({
        where: { id: record.userId },
        data: { emailVerified: true },
      });

      await tx.auditLog.create({
        data: {
          userId: record.userId,
          action: 'email_verified',
        },
      });
    });

    return { message: 'Email verified successfully.' };
  }

  async requestVerificationEmail(userId: string): Promise<{ message: string }> {
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new HttpError(404, 'User not found');
    }
    if (user.emailVerified) {
      return { message: 'Email is already verified.' };
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hmacSha256(rawToken, this.env.TOKEN_HASH_SECRET);
    const expiresAt = new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);
    const now = new Date();

    await this.db.$transaction(async (tx) => {
      await tx.verificationToken.updateMany({
        where: {
          userId: user.id,
          purpose: 'email_verification',
          usedAt: null,
        },
        data: { usedAt: now },
      });

      await tx.verificationToken.create({
        data: {
          userId: user.id,
          purpose: 'email_verification',
          tokenHash,
          expiresAt,
        },
      });
    });

    await this.onTokenGenerated({
      email: user.email,
      purpose: 'email_verification',
      token: rawToken,
      expiresAt,
    });

    return { message: 'Verification link sent. Tokens expire in 30 minutes.' };
  }

  async login(input: { email: string; password: string }): Promise<SessionTokens> {
    const email = normalizeEmail(input.email);
    const now = new Date();
    const user = await this.db.user.findUnique({ where: { email } });

    if (!user) {
      await verifyPasswordConstantTime(input.password, null);
      throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      await verifyPasswordConstantTime(input.password, null);
      throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const passwordMatch = await verifyPasswordConstantTime(input.password, user.passwordHash);
    if (!passwordMatch) {
      const nextFailed = user.failedLogins + 1;
      const shouldLock = nextFailed >= MAX_FAILED_LOGINS;

      await this.db.user.update({
        where: { id: user.id },
        data: {
          failedLogins: nextFailed,
          lockedUntil: shouldLock ? new Date(now.getTime() + LOCKOUT_DURATION_MS) : null,
        },
      });

      await recordAuditLog(this.db, user.id, shouldLock ? 'login_locked' : 'login_failed');
      throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const familyId = crypto.randomUUID();
    const tokenId = crypto.randomUUID();
    const refreshToken = signRefreshToken(user.id, familyId, tokenId, this.env.JWT_SECRET);
    const refreshTokenHash = hmacSha256(refreshToken, this.env.TOKEN_HASH_SECRET);
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);

    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          failedLogins: 0,
          lockedUntil: null,
        },
      });

      await tx.refreshToken.create({
        data: {
          id: tokenId,
          userId: user.id,
          familyId,
          tokenHash: refreshTokenHash,
          expiresAt: refreshExpiresAt,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'login_success',
        },
      });
    });

    const accessToken = signAccessToken(user.id, this.env.JWT_SECRET);

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
      },
    };
  }

  async refreshSession(rawRefreshToken: string | undefined): Promise<SessionTokens> {
    if (!rawRefreshToken) {
      throw new HttpError(401, 'Authentication required');
    }

    const decoded = verifyRefreshToken(rawRefreshToken, this.env.JWT_SECRET);
    if (!decoded) {
      throw new HttpError(401, 'Authentication required');
    }

    const tokenHash = hmacSha256(rawRefreshToken, this.env.TOKEN_HASH_SECRET);
    const record = await this.db.refreshToken.findUnique({ where: { tokenHash } });
    if (!record || record.userId !== decoded.sub) {
      throw new HttpError(401, 'Authentication required');
    }

    const now = new Date();

    // Reuse detection: if token was already revoked or rotated, revoke the entire session family.
    if (record.revokedAt !== null || record.replacedById !== null) {
      await this.db.$transaction(async (tx) => {
        await tx.refreshToken.updateMany({
          where: {
            familyId: record.familyId,
            userId: record.userId,
            revokedAt: null,
          },
          data: { revokedAt: now },
        });

        await tx.auditLog.create({
          data: {
            userId: record.userId,
            action: 'refresh_reuse_detected',
          },
        });
      });
      throw new HttpError(401, 'Session revoked due to token reuse');
    }

    if (record.expiresAt <= now) {
      await this.db.refreshToken.update({
        where: { id: record.id },
        data: { revokedAt: now },
      });
      throw new HttpError(401, 'Authentication required');
    }

    const user = await this.db.user.findUnique({ where: { id: record.userId } });
    if (!user) {
      throw new HttpError(401, 'Authentication required');
    }

    const newTokenId = crypto.randomUUID();
    const newRefreshToken = signRefreshToken(
      user.id,
      record.familyId,
      newTokenId,
      this.env.JWT_SECRET,
    );
    const newRefreshHash = hmacSha256(newRefreshToken, this.env.TOKEN_HASH_SECRET);
    const newExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);

    await this.db.$transaction(async (tx) => {
      await tx.refreshToken.create({
        data: {
          id: newTokenId,
          userId: user.id,
          familyId: record.familyId,
          tokenHash: newRefreshHash,
          expiresAt: newExpiresAt,
        },
      });

      await tx.refreshToken.update({
        where: { id: record.id },
        data: {
          revokedAt: now,
          replacedById: newTokenId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'token_refreshed',
        },
      });
    });

    const accessToken = signAccessToken(user.id, this.env.JWT_SECRET);

    return {
      accessToken,
      refreshToken: newRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
      },
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) {
      return;
    }

    const tokenHash = hmacSha256(rawRefreshToken, this.env.TOKEN_HASH_SECRET);
    const record = await this.db.refreshToken.findUnique({ where: { tokenHash } });
    if (!record) {
      return;
    }

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: {
          familyId: record.familyId,
          userId: record.userId,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });

      await tx.auditLog.create({
        data: {
          userId: record.userId,
          action: 'logout',
        },
      });
    });
  }

  async logoutAll(userId: string): Promise<void> {
    const now = new Date();
    await this.db.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: 'logout_all',
        },
      });
    });
  }

  async requestPasswordReset(rawEmail: string): Promise<{ message: string }> {
    const email = normalizeEmail(rawEmail);
    const user = await this.db.user.findUnique({ where: { email } });

    if (user) {
      const rawToken = generateOpaqueToken();
      const tokenHash = hmacSha256(rawToken, this.env.TOKEN_HASH_SECRET);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + VERIFICATION_TOKEN_TTL_MS);

      await this.db.$transaction(async (tx) => {
        await tx.verificationToken.updateMany({
          where: {
            userId: user.id,
            purpose: 'password_reset',
            usedAt: null,
          },
          data: { usedAt: now },
        });

        await tx.verificationToken.create({
          data: {
            userId: user.id,
            purpose: 'password_reset',
            tokenHash,
            expiresAt,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: 'password_reset_requested',
          },
        });
      });

      await this.onTokenGenerated({
        email: user.email,
        purpose: 'password_reset',
        token: rawToken,
        expiresAt,
      });
    }

    return {
      message: 'If an account matches that email, a password reset link has been sent.',
    };
  }

  async resetPassword(rawToken: string, newPassword: string): Promise<{ message: string }> {
    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      throw new HttpError(400, strength.reason ?? 'Password does not meet security requirements.');
    }

    const tokenHash = hmacSha256(rawToken, this.env.TOKEN_HASH_SECRET);
    const now = new Date();
    const record = await this.db.verificationToken.findUnique({ where: { tokenHash } });

    if (
      !record ||
      record.purpose !== 'password_reset' ||
      record.usedAt !== null ||
      record.expiresAt <= now
    ) {
      throw new HttpError(400, 'Password reset link is invalid or has expired.', 'INVALID_TOKEN');
    }

    const passwordHash = await hashPassword(newPassword);

    await this.db.$transaction(async (tx) => {
      await tx.verificationToken.update({
        where: { id: record.id },
        data: { usedAt: now },
      });

      await tx.user.update({
        where: { id: record.userId },
        data: {
          passwordHash,
          failedLogins: 0,
          lockedUntil: null,
        },
      });

      // Revoke all existing sessions on password change
      await tx.refreshToken.updateMany({
        where: {
          userId: record.userId,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });

      await tx.auditLog.create({
        data: {
          userId: record.userId,
          action: 'password_reset_completed',
        },
      });
    });

    return { message: 'Password updated successfully. Please log in with your new password.' };
  }

  async getMe(userId: string): Promise<{
    id: string;
    email: string;
    emailVerified: boolean;
    createdAt: Date;
  }> {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        emailVerified: true,
        createdAt: true,
      },
    });
    if (!user) {
      throw new HttpError(401, 'Authentication required');
    }
    return user;
  }
}
