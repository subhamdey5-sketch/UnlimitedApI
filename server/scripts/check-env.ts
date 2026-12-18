import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv, type AppEnv } from '../src/config/env.js';

export interface EnvCheckSummary {
  nodeEnv: AppEnv['NODE_ENV'];
  port: number;
  clientOrigin: string;
  cookieSameSite: AppEnv['COOKIE_SAME_SITE'];
  cookieSecure: boolean;
  cookieDomain: string | undefined;
  databaseHost: string;
  directHost: string | undefined;
  geminiModel: string;
  dailyGeminiCallCap: number;
}

function redactUriHost(uri: string): string {
  try {
    const parsed = new URL(uri);
    const port = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${parsed.hostname}${port}${parsed.pathname}`;
  } catch {
    return '[invalid-uri]';
  }
}

/**
 * Validates raw environment variables with parseEnv and returns non-secret summary fields.
 */
export function runEnvCheck(rawEnv: Record<string, string | undefined>): EnvCheckSummary {
  const env = parseEnv(rawEnv);
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    clientOrigin: env.CLIENT_ORIGIN,
    cookieSameSite: env.COOKIE_SAME_SITE,
    cookieSecure: env.COOKIE_SECURE,
    cookieDomain: env.COOKIE_DOMAIN,
    databaseHost: redactUriHost(env.DATABASE_URL),
    directHost: env.DIRECT_URL ? redactUriHost(env.DIRECT_URL) : undefined,
    geminiModel: env.GEMINI_MODEL,
    dailyGeminiCallCap: env.DAILY_GEMINI_CALL_CAP,
  };
}

function loadNearestEnvFiles(): void {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const serverEnvPath = path.resolve(scriptDir, '..', '.env');
  const rootEnvPath = path.resolve(scriptDir, '..', '..', '.env');

  if (existsSync(serverEnvPath)) {
    dotenv.config({ path: serverEnvPath, override: false });
  } else if (existsSync(rootEnvPath)) {
    dotenv.config({ path: rootEnvPath, override: false });
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  loadNearestEnvFiles();
  try {
    const summary = runEnvCheck(process.env);
    console.info('Environment validation passed:', summary);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Environment validation failed.');
    process.exit(1);
  }
}
