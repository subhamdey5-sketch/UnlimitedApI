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

async function ensureCsrfToken(): Promise<string> {
  if (cachedCsrfToken) {
    return cachedCsrfToken;
  }
  const res = await fetch(apiUrl('/api/auth/csrf'), {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error('Could not obtain CSRF token.');
  }
  const data = (await res.json()) as { csrfToken: string };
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

  const res = await fetch(apiUrl(path), {
    method,
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 403 && method !== 'GET') {
    // Refresh CSRF token once if cookie expired/rotated
    clearCachedCsrfToken();
    headers['X-CSRF-Token'] = await ensureCsrfToken();
    const retry = await fetch(apiUrl(path), {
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
  const data = text ? (JSON.parse(text) as unknown) : {};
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
