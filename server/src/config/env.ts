import { z } from 'zod';

const DOMAIN_REGEX = /^\.?[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/;

const booleanStringSchema = z
  .enum(['true', 'false'])
  .transform((val) => val === 'true')
  .optional();

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CLIENT_ORIGIN: z
      .string()
      .url('CLIENT_ORIGIN must be a valid URL (e.g. http://localhost:5173)')
      .refine((val) => !val.endsWith('/'), 'CLIENT_ORIGIN must not have a trailing slash'),
    COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).optional(),
    COOKIE_SECURE: booleanStringSchema,
    COOKIE_DOMAIN: z
      .string()
      .trim()
      .min(1)
      .refine(
        (val) => DOMAIN_REGEX.test(val),
        'COOKIE_DOMAIN must be a valid domain without scheme or port (e.g. .example.com)',
      )
      .optional(),
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
        'DATABASE_URL must be a valid Postgres connection URI',
      ),
    DIRECT_URL: z
      .string()
      .refine(
        (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
        'DIRECT_URL must be a valid Postgres connection URI',
      )
      .optional(),
    GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required'),
    GEMINI_MODEL: z.string().trim().min(1).default('gemini-2.5-flash'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),
    TOKEN_HASH_SECRET: z
      .string()
      .min(32, 'TOKEN_HASH_SECRET must be at least 32 characters')
      .optional(),
    LEGAL_CONTACT_EMAIL: z.string().email().default('privacy@example.com'),
    DAILY_GEMINI_CALL_CAP: z.coerce.number().int().min(1).max(100_000).default(500),
    SMTP_HOST: z.string().trim().min(1).default('smtp.gmail.com'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
    SMTP_USER: z.string().trim().email().default('rasmiranjandhal0@gmail.com'),
    SMTP_PASS: z.string().trim().min(1).optional(),
    SMTP_FROM: z.string().trim().min(1).default('PR Review Copilot <rasmiranjandhal0@gmail.com>'),
    GOOGLE_CLIENT_ID: z.string().trim().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().trim().min(1).optional(),
    GOOGLE_CALLBACK_URL: z.string().url().optional(),
  })
  .superRefine((data, ctx) => {
    const resolvedSameSite =
      data.COOKIE_SAME_SITE ?? (data.NODE_ENV === 'production' ? 'none' : 'strict');

    if (resolvedSameSite === 'none' && data.COOKIE_SECURE === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE cannot be false when COOKIE_SAME_SITE is "none"',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (!data.DIRECT_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DIRECT_URL'],
          message: 'DIRECT_URL is required in production for Prisma migrations',
        });
      }

      if (data.COOKIE_SECURE === false) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECURE'],
          message: 'COOKIE_SECURE cannot be false in production',
        });
      }

      const originUrl = new URL(data.CLIENT_ORIGIN);
      if (originUrl.protocol !== 'https:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CLIENT_ORIGIN'],
          message: 'CLIENT_ORIGIN must use https:// in production',
        });
      }
      if (originUrl.hostname === 'localhost' || originUrl.hostname === '127.0.0.1') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CLIENT_ORIGIN'],
          message: 'CLIENT_ORIGIN cannot point to localhost in production',
        });
      }

      if (data.GEMINI_API_KEY === 'replace-with-your-gemini-api-key') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['GEMINI_API_KEY'],
          message: 'GEMINI_API_KEY must be set to a real key in production',
        });
      }

      if (data.JWT_SECRET.startsWith('replace-with-')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message: 'JWT_SECRET cannot use the example placeholder in production',
        });
      }

      if (/^0+$/.test(data.ENCRYPTION_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ENCRYPTION_KEY'],
          message: 'ENCRYPTION_KEY cannot be all zeros in production',
        });
      }

      if (data.TOKEN_HASH_SECRET?.startsWith('replace-with-')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TOKEN_HASH_SECRET'],
          message: 'TOKEN_HASH_SECRET cannot use the example placeholder in production',
        });
      }
    }
  });

export type CookieSameSite = 'strict' | 'lax' | 'none';

export type AppEnv = Omit<z.infer<typeof envSchema>, 'COOKIE_SECURE' | 'COOKIE_SAME_SITE'> & {
  TOKEN_HASH_SECRET: string;
  COOKIE_SAME_SITE: CookieSameSite;
  COOKIE_SECURE: boolean;
};

/**
 * Validates raw environment variables with Zod and fails loudly with clear field errors.
 */
export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  // In production across Vercel (frontend) & Render (backend), cross-origin cookies require SameSite=None; Secure.
  const cookieSameSite: CookieSameSite =
    result.data.COOKIE_SAME_SITE ?? (result.data.NODE_ENV === 'production' ? 'none' : 'strict');

  const cookieSecure =
    result.data.COOKIE_SECURE ??
    (result.data.NODE_ENV === 'production' || cookieSameSite === 'none');

  return {
    ...result.data,
    TOKEN_HASH_SECRET: result.data.TOKEN_HASH_SECRET ?? result.data.JWT_SECRET,
    COOKIE_SAME_SITE: cookieSameSite,
    COOKIE_SECURE: cookieSecure,
  };
}
