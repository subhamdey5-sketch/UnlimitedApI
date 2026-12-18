import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

const validEnv = {
  NODE_ENV: 'test',
  PORT: '4000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pr_review_copilot',
  GEMINI_API_KEY: 'test-gemini-key',
  JWT_SECRET: 'a'.repeat(32),
  ENCRYPTION_KEY: 'b'.repeat(64),
};

describe('parseEnv', () => {
  it('accepts valid environment configuration', () => {
    const parsed = parseEnv(validEnv);
    expect(parsed.NODE_ENV).toBe('test');
    expect(parsed.PORT).toBe(4000);
    expect(parsed.TOKEN_HASH_SECRET).toBe(validEnv.JWT_SECRET);
  });

  it('fails loudly when required secrets are missing or malformed', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        GEMINI_API_KEY: '',
        JWT_SECRET: 'short',
        ENCRYPTION_KEY: 'not-hex',
      }),
    ).toThrow(/Invalid environment configuration/);
  });

  it('rejects trailing slash on CLIENT_ORIGIN', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        CLIENT_ORIGIN: 'http://localhost:5173/',
      }),
    ).toThrow(/CLIENT_ORIGIN/);
  });

  it('defaults GEMINI_MODEL to gemini-2.5-flash and allows overriding it via env', () => {
    expect(parseEnv(validEnv).GEMINI_MODEL).toBe('gemini-2.5-flash');
    expect(parseEnv({ ...validEnv, GEMINI_MODEL: 'gemini-2.5-pro' }).GEMINI_MODEL).toBe(
      'gemini-2.5-pro',
    );
  });
});
