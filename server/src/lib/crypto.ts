import crypto from 'node:crypto';

/**
 * Encrypts a secret (e.g., GitHub PAT) using AES-256-GCM with AAD bound to userId.
 */
export function encryptSecret(
  plaintext: string,
  hexKey: string,
  userId: string,
): { encryptedToken: string; iv: string; authTag: string } {
  const key = Buffer.from(hexKey, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedToken: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

/**
 * Decrypts an AES-256-GCM encrypted secret bound to userId via AAD.
 */
export function decryptSecret(
  payload: { encryptedToken: string; iv: string; authTag: string },
  hexKey: string,
  userId: string,
): string {
  const key = Buffer.from(hexKey, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.encryptedToken, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Computes an HMAC-SHA256 hex digest for storing tokens and IP hashes safely.
 */
export function hmacSha256(value: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

/**
 * Compares two strings in constant time when lengths match.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
