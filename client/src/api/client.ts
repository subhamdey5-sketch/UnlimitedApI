import { apiUrl } from './url';

export interface AuthUser {
  id: string;
  email: string;
  emailVerified: boolean;
  createdAt?: string;
}

export interface ApiErrorShape {
  error:
    | string
    | {
        code: string;
        message: string;
        details?: Array<{ path: string; message: string }>;
      };
  issues?: Array<{ path: string; message: string }>;
}

let cachedCsrfToken: string | null = null;

const HTML_RETRY_DELAY_MS = 2500;
const MAX_HTML_RETRIES = 3;

function isHtmlPayload(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || trimmed.startsWith('<');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function fetchWithColdStartRetry(input: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_HTML_RETRIES; attempt += 1) {
    const res = await fetch(input, init);
    const headers = res.headers as Headers | undefined;
    const contentType = headers ? (headers.get('content-type') ?? '') : '';
    if (contentType.includes('text/html') && attempt < MAX_HTML_RETRIES) {
      await sleep(HTML_RETRY_DELAY_MS);
      continue;
    }
    return res;
  }
  return fetch(input, init);
}

async function ensureCsrfToken(): Promise<string> {
  if (cachedCsrfToken) {
    return cachedCsrfToken;
  }
  const res = await fetchWithColdStartRetry(apiUrl('/api/auth/csrf'), {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error('Could not obtain CSRF token.');
  }
  const data = await parseJsonResponse<{ csrfToken: string }>(res);
  cachedCsrfToken = data.csrfToken;
  return data.csrfToken;
}

export function clearCachedCsrfToken(): void {
  cachedCsrfToken = null;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (method !== 'GET') {
    headers['X-CSRF-Token'] = await ensureCsrfToken();
  }

  const res = await fetchWithColdStartRetry(apiUrl(path), {
    method,
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 403 && method !== 'GET') {
    // Refresh CSRF token once if cookie expired/rotated
    clearCachedCsrfToken();
    headers['X-CSRF-Token'] = await ensureCsrfToken();
    const retry = await fetchWithColdStartRetry(apiUrl(path), {
      method,
      credentials: 'include',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    return parseJsonResponse<T>(retry);
  }

  return parseJsonResponse<T>(res);
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (isHtmlPayload(text)) {
    throw new Error(
      'Backend server is waking up on Render. Please wait a few seconds and try again.',
    );
  }
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      throw new Error(`Unexpected response from server (HTTP ${String(res.status)}).`);
    }
  }
  if (
    data !== null &&
    typeof data === 'object' &&
    'csrfToken' in data &&
    typeof (data as { csrfToken?: unknown }).csrfToken === 'string'
  ) {
    cachedCsrfToken = (data as { csrfToken: string }).csrfToken;
  }
  if (!res.ok) {
    const errShape = data as Partial<ApiErrorShape>;
    if (errShape.error && typeof errShape.error === 'object') {
      const firstDetail = errShape.error.details?.[0]?.message;
      throw new Error(firstDetail ?? errShape.error.message);
    }
    const firstIssue = errShape.issues?.[0]?.message;
    throw new Error(firstIssue ?? errShape.error ?? `Request failed (${String(res.status)})`);
  }
  return data as T;
}
