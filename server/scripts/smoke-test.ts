import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SmokeCheckResult {
  name: string;
  status: number;
  detail: string;
}

function resolveApiEndpoint(baseUrl: string, apiPath: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  if (cleaned.endsWith('/api') && normalizedPath.startsWith('/api')) {
    return `${cleaned.slice(0, -4)}${normalizedPath}`;
  }
  return `${cleaned}${normalizedPath}`;
}

function extractErrorMessage(payload: unknown): string {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const errVal = (payload as { error?: unknown }).error;
    if (typeof errVal === 'string') {
      return errVal;
    }
    if (errVal && typeof errVal === 'object' && 'message' in errVal) {
      const msg = (errVal as { message?: unknown }).message;
      if (typeof msg === 'string') {
        return msg;
      }
    }
  }
  return '';
}

function extractCsrfCookiePair(res: Response): string {
  const headersWithGetSetCookie = res.headers as unknown as {
    getSetCookie?: () => string[];
  };
  const cookieList =
    typeof headersWithGetSetCookie.getSetCookie === 'function'
      ? headersWithGetSetCookie.getSetCookie()
      : (res.headers.get('set-cookie') ?? '').split(/,(?=[^;]+?=)/);

  for (const rawCookie of cookieList) {
    const trimmed = rawCookie.trim();
    if (trimmed.startsWith('pr_csrf=')) {
      return trimmed.split(';')[0] ?? '';
    }
  }
  return '';
}

/**
 * Runs deployment smoke assertions against a running API or Vercel-proxied base URL.
 */
export async function runSmokeTests(
  rawBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SmokeCheckResult[]> {
  let parsedBase: URL;
  try {
    parsedBase = new URL(rawBaseUrl.trim());
  } catch {
    throw new Error(`Invalid smoke-test base URL: "${rawBaseUrl}"`);
  }

  if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
    throw new Error(`Smoke-test base URL must use http:// or https://, got "${rawBaseUrl}"`);
  }

  const baseUrl = rawBaseUrl.trim().replace(/\/+$/, '');
  const results: SmokeCheckResult[] = [];

  // 1. Health endpoint returns 200 and exposes expected security headers
  const healthRes = await fetchImpl(resolveApiEndpoint(baseUrl, '/api/health'), {
    method: 'GET',
  });
  if (healthRes.status !== 200) {
    throw new Error(
      `Smoke check failed: GET /api/health returned HTTP ${String(healthRes.status)} (expected 200).`,
    );
  }
  const healthJson = (await healthRes.json()) as { ok?: unknown; status?: unknown };
  if (healthJson.ok !== true) {
    throw new Error('Smoke check failed: GET /api/health JSON did not report ok=true.');
  }

  const nosniff = healthRes.headers.get('x-content-type-options');
  const csp = healthRes.headers.get('content-security-policy');
  const poweredBy = healthRes.headers.get('x-powered-by');
  if (nosniff !== 'nosniff') {
    throw new Error(
      `Smoke check failed: missing X-Content-Type-Options: nosniff header (got ${String(nosniff)}).`,
    );
  }
  if (!csp || !csp.includes("default-src 'self'")) {
    throw new Error('Smoke check failed: missing or weak Content-Security-Policy header.');
  }
  if (poweredBy !== null) {
    throw new Error(`Smoke check failed: X-Powered-By header leaked (${poweredBy}).`);
  }
  results.push(
    { name: 'GET /api/health', status: healthRes.status, detail: '200 OK' },
    {
      name: 'Security headers',
      status: healthRes.status,
      detail: 'CSP, X-Content-Type-Options=nosniff, no X-Powered-By',
    },
  );

  // 2. Protected route returns 401 without an auth cookie
  const unauthRes = await fetchImpl(resolveApiEndpoint(baseUrl, '/api/runs'), {
    method: 'GET',
  });
  if (unauthRes.status !== 401) {
    throw new Error(
      `Smoke check failed: unauthenticated GET /api/runs returned ${String(unauthRes.status)} (expected 401).`,
    );
  }
  results.push({
    name: 'GET /api/runs (unauthenticated)',
    status: unauthRes.status,
    detail: '401 Unauthorized',
  });

  // Fetch CSRF cookie + token for state-changing smoke checks
  const csrfRes = await fetchImpl(resolveApiEndpoint(baseUrl, '/api/auth/csrf'), {
    method: 'GET',
  });
  if (csrfRes.status !== 200) {
    throw new Error(`Smoke check failed: GET /api/auth/csrf returned ${String(csrfRes.status)}.`);
  }
  const csrfJson = (await csrfRes.json()) as { csrfToken?: unknown };
  const csrfToken = typeof csrfJson.csrfToken === 'string' ? csrfJson.csrfToken : '';
  const csrfCookiePair = extractCsrfCookiePair(csrfRes);
  if (!csrfToken || !csrfCookiePair) {
    throw new Error('Smoke check failed: CSRF endpoint did not return token and pr_csrf cookie.');
  }

  // 3. Signup rejects without Terms & Privacy consent (400)
  const signupRes = await fetchImpl(resolveApiEndpoint(baseUrl, '/api/auth/signup'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: csrfCookiePair,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      email: `smoke-${String(Date.now())}@example.com`,
      password: 'SmokeTestStrongPassword!2026',
      termsAccepted: false,
      privacyAccepted: false,
    }),
  });
  if (signupRes.status !== 400) {
    throw new Error(
      `Smoke check failed: POST /api/auth/signup without consent returned ${String(signupRes.status)} (expected 400).`,
    );
  }
  results.push({
    name: 'POST /api/auth/signup (no consent)',
    status: signupRes.status,
    detail: '400 Rejected without consent',
  });

  // 4. Login with wrong credentials returns generic 401 message
  const loginRes = await fetchImpl(resolveApiEndpoint(baseUrl, '/api/auth/login'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: csrfCookiePair,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      email: `smoke-missing-${String(Date.now())}@example.com`,
      password: 'SmokeWrongPassword!2026',
    }),
  });
  const loginJson = (await loginRes.json().catch(() => ({}))) as unknown;
  const loginMsg = extractErrorMessage(loginJson);
  if (loginRes.status !== 401 || loginMsg !== 'Invalid email or password') {
    throw new Error(
      `Smoke check failed: wrong-credential login returned HTTP ${String(loginRes.status)} with "${loginMsg}" (expected 401 "Invalid email or password").`,
    );
  }
  results.push({
    name: 'POST /api/auth/login (invalid creds)',
    status: loginRes.status,
    detail: `401 "${loginMsg}"`,
  });

  return results;
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const targetUrl = process.argv[2] ?? process.env['SMOKE_BASE_URL'] ?? 'http://localhost:4000';
  runSmokeTests(targetUrl)
    .then((checks) => {
      console.info(`Smoke checks passed against ${targetUrl}:`);
      for (const item of checks) {
        console.info(`  [PASS] ${item.name} -> ${item.detail}`);
      }
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : 'Smoke test failed.');
      process.exit(1);
    });
}
