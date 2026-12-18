import bcrypt from 'bcrypt';

export const BCRYPT_COST = 12;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BYTES = 72;

// Valid bcrypt cost-12 hash used when an account does not exist to equalize login timing.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  'dummy-timing-equalizer-password-never-used',
  BCRYPT_COST,
);

const COMMON_PASSWORDS = new Set([
  'password1234',
  'password12345',
  'password123456',
  '123456789012',
  '1234567890123',
  'qwerty123456',
  'qwertyuiop12',
  'admin1234567',
  'letmein12345',
  'welcome12345',
  'iloveyou1234',
  'princess1234',
  'football1234',
  'baseball1234',
  'dragon123456',
  'monkey123456',
  'sunshine1234',
  'superman1234',
  'trustno11234',
  'passw0rd1234',
  'changeme1234',
  'correcthorse',
  'correcthorsebatterystaple',
  'aaaaaaaaaaaa',
  '000000000000',
  '111111111111',
  'abc123456789',
  'prreviewcopilot',
  'copilot12345',
  'github123456',
]);

export interface PasswordValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validates password length (min 12 chars, max 72 UTF-8 bytes) and rejects common passwords.
 */
export function validatePasswordStrength(password: string): PasswordValidationResult {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${String(MIN_PASSWORD_LENGTH)} characters long.`,
    };
  }

  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return {
      valid: false,
      reason: `Password must not exceed ${String(MAX_PASSWORD_BYTES)} bytes.`,
    };
  }

  const normalized = password.toLowerCase().trim();
  if (COMMON_PASSWORDS.has(normalized)) {
    return {
      valid: false,
      reason: 'This password is too common. Choose a stronger passphrase.',
    };
  }

  if (/^(.)\1+$/.test(password)) {
    return {
      valid: false,
      reason: 'Password cannot consist of a single repeated character.',
    };
  }

  return { valid: true };
}

/**
 * Hashes a password with bcrypt cost 12.
 */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/**
 * Verifies a password against a stored bcrypt hash, or runs a dummy comparison if null.
 */
export async function verifyPasswordConstantTime(
  password: string,
  storedHash: string | null,
): Promise<boolean> {
  if (!storedHash) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return bcrypt.compare(password, storedHash);
}
