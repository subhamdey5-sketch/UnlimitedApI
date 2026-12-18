import path from 'node:path';
import { HttpError } from '../middleware/error.middleware.js';
import { sanitizeRepoPath } from './tools.js';
import type { WorkspaceFile } from './types.js';

export const MAX_UPLOAD_FILES = 10;
export const MAX_UPLOAD_FILE_BYTES = 200 * 1024; // 200 KB each

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.cpp',
  '.c',
  '.h',
  '.hpp',
  '.sql',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.sh',
  '.css',
  '.html',
  '.prisma',
]);

export interface RawUploadedFileInput {
  path: string;
  content: string;
}

/**
 * Validates uploaded repository files for path traversal, allowlisted extensions,
 * and per-file byte limits, returning an in-memory map keyed by sanitized paths.
 */
export function validateUploadedFiles(files: readonly RawUploadedFileInput[]): {
  fileMap: Map<string, WorkspaceFile>;
  sourceRef: string;
} {
  if (files.length === 0 || files.length > MAX_UPLOAD_FILES) {
    throw new HttpError(
      400,
      `Between 1 and ${String(MAX_UPLOAD_FILES)} files are allowed per upload.`,
      'VALIDATION_ERROR',
    );
  }

  const fileMap = new Map<string, WorkspaceFile>();

  for (const f of files) {
    let safePath: string;
    try {
      safePath = sanitizeRepoPath(f.path);
    } catch (err) {
      throw new HttpError(
        400,
        err instanceof Error ? err.message : 'Invalid uploaded file path.',
        'VALIDATION_ERROR',
      );
    }

    const ext = path.posix.extname(safePath).toLowerCase();
    if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
      throw new HttpError(
        400,
        `Disallowed file extension "${ext || '(none)'}" for "${safePath}".`,
        'VALIDATION_ERROR',
      );
    }

    const byteLength = Buffer.byteLength(f.content, 'utf8');
    if (byteLength > MAX_UPLOAD_FILE_BYTES) {
      throw new HttpError(
        400,
        `File "${safePath}" exceeds maximum size of 200 KB.`,
        'VALIDATION_ERROR',
      );
    }

    fileMap.set(safePath, {
      path: safePath,
      lines: f.content.split(/\r?\n/),
      byteLength,
    });
  }

  return {
    fileMap,
    sourceRef: `upload:${String(fileMap.size)}-files`,
  };
}
