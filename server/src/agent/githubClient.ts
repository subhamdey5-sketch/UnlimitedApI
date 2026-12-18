import {
  GITHUB_MAX_RETRIES,
  type GitHubPostReviewResult,
  type GitHubPrClient,
  type GitHubPrFetchResult,
  type GitHubPrFilePayload,
  type GitHubReviewCommentInput,
  type GitHubTokenValidationResult,
  type ParsedPrUrl,
} from './types.js';

const OWNER_REPO_SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;

export class GitHubApiError extends Error {
  public readonly statusCode: number;
  public readonly userActionRequired: boolean;

  constructor(statusCode: number, message: string, userActionRequired = false) {
    super(message);
    this.statusCode = statusCode;
    this.userActionRequired = userActionRequired;
    this.name = 'GitHubApiError';
  }
}

/**
 * Strictly parses a GitHub Pull Request URL to prevent SSRF or arbitrary URL fetching.
 */
export function parseGitHubPrUrl(rawUrl: string): ParsedPrUrl {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new GitHubApiError(400, 'Invalid GitHub PR URL.');
  }

  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port !== '') {
    throw new GitHubApiError(400, 'Only https://github.com pull request URLs are allowed.');
  }

  if (url.username !== '' || url.password !== '') {
    throw new GitHubApiError(400, 'Credentials in URL are not allowed.');
  }

  const segments = url.pathname.split('/').filter((s) => s.length > 0);
  if (segments.length !== 4 || segments[2] !== 'pull') {
    throw new GitHubApiError(
      400,
      'PR URL must match https://github.com/<owner>/<repo>/pull/<number>.',
    );
  }

  const owner = segments[0] ?? '';
  const repo = segments[1] ?? '';
  const prSegment = segments[3] ?? '';

  if (
    !OWNER_REPO_SEGMENT.test(owner) ||
    !OWNER_REPO_SEGMENT.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    throw new GitHubApiError(400, 'Invalid repository owner or name in PR URL.');
  }

  if (!/^[1-9][0-9]{0,9}$/.test(prSegment)) {
    throw new GitHubApiError(400, 'Invalid pull request number in PR URL.');
  }

  const pullNumber = Number(prSegment);
  return {
    owner,
    repo,
    pullNumber,
    canonicalUrl: `https://github.com/${owner}/${repo}/pull/${String(pullNumber)}`,
  };
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FetchGitHubOptions {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  baseDelayMs?: number;
}

/**
 * Retries a GitHub API request with exponential backoff (up to 3 attempts) on transient errors.
 */
async function fetchJsonWithBackoff<T>(
  url: string,
  headers: Record<string, string>,
  opts: FetchGitHubOptions,
): Promise<T> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const sleepFn = opts.sleepImpl ?? defaultSleep;
  const baseDelayMs = opts.baseDelayMs ?? 200;

  let lastError: unknown;

  for (let attempt = 1; attempt <= GITHUB_MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetchFn(url, { method: 'GET', headers });

      if (response.status === 404) {
        throw new GitHubApiError(
          404,
          'Pull request was not found or your GitHub token does not have access. Please verify the URL or provide a token with access.',
          true,
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new GitHubApiError(
          response.status,
          'GitHub denied access (missing or insufficient token permissions). Please check your GitHub token in Settings.',
          true,
        );
      }

      if (!response.ok) {
        if (isRetryableStatus(response.status) && attempt < GITHUB_MAX_RETRIES) {
          await sleepFn(baseDelayMs * 2 ** (attempt - 1));
          continue;
        }
        throw new GitHubApiError(
          response.status,
          `GitHub API returned status ${String(response.status)}.`,
        );
      }

      return (await response.json()) as T;
    } catch (err) {
      if (err instanceof GitHubApiError && !isRetryableStatus(err.statusCode)) {
        throw err;
      }
      lastError = err;
      if (attempt < GITHUB_MAX_RETRIES) {
        await sleepFn(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }
    }
  }

  if (lastError instanceof GitHubApiError) {
    throw lastError;
  }
  throw new GitHubApiError(502, 'Failed to reach GitHub API after retries.');
}

interface GitHubPrMetaResponse {
  title: string;
  head: { sha: string };
  base: { sha: string };
}

interface GitHubPrFileResponse {
  filename: string;
  status: string;
  patch?: string;
  contents_url?: string;
}

interface GitHubContentResponse {
  content?: string;
  encoding?: string;
  size?: number;
}

interface GitHubReviewCreateResponse {
  id: number;
  html_url: string;
}

export class RestGitHubPrClient implements GitHubPrClient {
  private readonly opts: FetchGitHubOptions;

  constructor(opts: FetchGitHubOptions = {}) {
    this.opts = opts;
  }

  async validateTokenScopes(token: string): Promise<GitHubTokenValidationResult> {
    const fetchFn = this.opts.fetchImpl ?? fetch;
    const response = await fetchFn('https://api.github.com/user', {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'PR-Review-Copilot/0.1',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });

    if (response.status === 401 || response.status === 403) {
      throw new GitHubApiError(400, 'GitHub token is invalid or lacks access.');
    }

    if (!response.ok) {
      throw new GitHubApiError(502, `GitHub API returned status ${String(response.status)}.`);
    }

    const rawScopes = response.headers.get('x-oauth-scopes');
    if (rawScopes === null || rawScopes.trim() === '') {
      // Fine-grained PATs do not return X-OAuth-Scopes; /user 200 validates token authenticity
      return { valid: true, scopes: ['fine-grained'] };
    }

    const scopes = rawScopes
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return { valid: true, scopes };
  }

  async postPrReviewComments(
    pr: ParsedPrUrl,
    token: string,
    comments: GitHubReviewCommentInput[],
  ): Promise<GitHubPostReviewResult> {
    const fetchFn = this.opts.fetchImpl ?? fetch;
    const sleepFn = this.opts.sleepImpl ?? defaultSleep;
    const baseDelayMs = this.opts.baseDelayMs ?? 200;
    const url = `https://api.github.com/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${String(pr.pullNumber)}/reviews`;

    for (let attempt = 1; attempt <= GITHUB_MAX_RETRIES; attempt += 1) {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'PR-Review-Copilot/0.1',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: JSON.stringify({
          event: 'COMMENT',
          body: 'PR Review Copilot: approved findings',
          comments: comments.map((c) => ({
            path: c.path,
            line: c.line,
            side: 'RIGHT',
            body: c.body,
          })),
        }),
      });

      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new GitHubApiError(
          response.status,
          'GitHub denied permission to post review comments on this pull request.',
          true,
        );
      }

      if (!response.ok) {
        if (isRetryableStatus(response.status) && attempt < GITHUB_MAX_RETRIES) {
          await sleepFn(baseDelayMs * 2 ** (attempt - 1));
          continue;
        }
        throw new GitHubApiError(
          502,
          `GitHub API failed while posting comments (${String(response.status)}).`,
        );
      }

      const data = (await response.json()) as GitHubReviewCreateResponse;
      return {
        reviewId: data.id,
        htmlUrl: data.html_url,
      };
    }

    throw new GitHubApiError(502, 'Failed to post review comments to GitHub after retries.');
  }

  async fetchPullRequest(pr: ParsedPrUrl, token?: string): Promise<GitHubPrFetchResult> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'PR-Review-Copilot/0.1',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const baseUrl = `https://api.github.com/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${String(pr.pullNumber)}`;
    const meta = await fetchJsonWithBackoff<GitHubPrMetaResponse>(baseUrl, headers, this.opts);
    const rawFiles = await fetchJsonWithBackoff<GitHubPrFileResponse[]>(
      `${baseUrl}/files?per_page=30`,
      headers,
      this.opts,
    );

    const files: GitHubPrFilePayload[] = [];
    for (const file of rawFiles) {
      let rawContent: string | undefined;
      let bytes = Buffer.byteLength(file.patch ?? '', 'utf8');

      if (file.status !== 'removed' && file.contents_url?.startsWith('https://api.github.com/')) {
        try {
          const contentRes = await fetchJsonWithBackoff<GitHubContentResponse>(
            file.contents_url,
            headers,
            this.opts,
          );
          if (typeof contentRes.size === 'number') {
            bytes = contentRes.size;
          }
          if (
            contentRes.encoding === 'base64' &&
            typeof contentRes.content === 'string' &&
            bytes <= 102_400
          ) {
            rawContent = Buffer.from(contentRes.content, 'base64').toString('utf8');
          }
        } catch {
          // Fall back to diff patch if file contents endpoint is unavailable
        }
      }

      files.push({
        filename: file.filename,
        status: file.status,
        patch: file.patch,
        rawContent,
        bytes,
      });
    }

    return {
      title: meta.title,
      headSha: meta.head.sha,
      baseSha: meta.base.sha,
      files,
    };
  }
}
