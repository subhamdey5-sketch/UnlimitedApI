const rawBase = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

/**
 * Resolves API URLs against VITE_API_BASE_URL when configured for direct cross-site requests,
 * or keeps relative /api paths when served behind one domain (local Vite proxy or Vercel rewrites).
 */
export function apiUrl(path: string): string {
  if (!rawBase) {
    return path;
  }
  return `${rawBase}${path.startsWith('/') ? path : `/${path}`}`;
}
