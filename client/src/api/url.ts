const explicitBase = (import.meta.env.VITE_API_BASE_URL ?? '').trim();
const fallbackUrl = (import.meta.env.VITE_API_URL ?? '').trim();
const configuredBase = (explicitBase || fallbackUrl || '/api').replace(/\/+$/, '');

/**
 * Resolves API paths against VITE_API_BASE_URL or VITE_API_URL (default "/api").
 * Supports same-origin proxying (Vite dev /api proxy or Vercel /api/(.*) rewrite)
 * without duplicating the "/api" prefix, as well as an explicit Render backend origin.
 */
export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!configuredBase || configuredBase === '/api') {
    return normalizedPath.startsWith('/api') ? normalizedPath : `/api${normalizedPath}`;
  }
  if (configuredBase.endsWith('/api') && normalizedPath.startsWith('/api')) {
    return `${configuredBase.slice(0, -4)}${normalizedPath}`;
  }
  return `${configuredBase}${normalizedPath}`;
}
