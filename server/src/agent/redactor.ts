const SECRET_PATTERNS: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9_]{12,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\b(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*["']?[^\s"',}]+/gi,
];

/**
 * Redacts tokens, API keys, and any explicitly provided secret strings from text.
 */
export function redactText(input: string, extraSecrets: readonly string[] = []): string {
  let output = input;

  for (const secret of extraSecrets) {
    if (secret.length >= 6) {
      output = output.split(secret).join('[REDACTED]');
    }
  }

  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, '[REDACTED]');
  }

  return output;
}

/**
 * Recursively redacts secrets from arbitrary JSON-compatible payloads.
 */
export function redactSecrets(value: unknown, extraSecrets: readonly string[] = []): unknown {
  if (typeof value === 'string') {
    return redactText(value, extraSecrets);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, extraSecrets));
  }

  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (
        lower.includes('token') ||
        lower.includes('secret') ||
        lower.includes('password') ||
        lower.includes('apikey') ||
        lower.includes('api_key') ||
        lower === 'authorization'
      ) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSecrets(val, extraSecrets);
      }
    }
    return out;
  }

  return value;
}
