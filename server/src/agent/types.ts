export const MAX_FILES_PER_RUN = 20;
export const MAX_FILE_BYTES = 100 * 1024; // 100 KB per file
export const MAX_READ_LINES = 150;
export const MAX_TOOL_CALLS_PER_RUN = 25;
export const MAX_TOKENS_PER_RUN = 100_000;
export const MAX_LLM_CALLS_PER_RUN = 25;
export const GITHUB_MAX_RETRIES = 3;

export type TraceStepKind = 'plan' | 'tool_call' | 'observation' | 'error' | 'final';

export interface TraceEventRecord {
  seq: number;
  kind: TraceStepKind;
  payload: Record<string, unknown>;
}

export interface WorkspaceFile {
  path: string;
  lines: string[];
  patch?: string;
  byteLength: number;
}

export interface SkippedFileInfo {
  path: string;
  reason: string;
}

export interface RunWorkspace {
  runId: string;
  userId: string;
  sourceType: 'github_pr' | 'upload';
  sourceRef: string;
  files: Map<string, WorkspaceFile>;
  skippedFiles: SkippedFileInfo[];
  planSteps: string[];
  toolCallCount: number;
  totalTokens: number;
}

export interface ParsedPrUrl {
  owner: string;
  repo: string;
  pullNumber: number;
  canonicalUrl: string;
}

export interface ParsedRepoUrl {
  owner: string;
  repo: string;
  canonicalUrl: string;
}

export type ParsedGitHubTargetUrl =
  ({ kind: 'pr' } & ParsedPrUrl) | ({ kind: 'repo' } & ParsedRepoUrl);

export interface GitHubOpenPrSummary {
  number: number;
  title: string;
  htmlUrl: string;
}

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  htmlUrl: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  openIssuesCount: number;
  updatedAt: string;
}

export interface GitHubPrFilePayload {
  filename: string;
  status: string;
  patch?: string;
  rawContent?: string;
  bytes?: number;
}

export interface GitHubPrFetchResult {
  title: string;
  headSha: string;
  baseSha: string;
  files: GitHubPrFilePayload[];
  openPullRequests?: GitHubOpenPrSummary[];
}

export interface GitHubTokenValidationResult {
  valid: boolean;
  scopes: string[];
}

export interface GitHubReviewCommentInput {
  path: string;
  line: number;
  body: string;
}

export interface GitHubPostReviewResult {
  reviewId: number;
  htmlUrl: string;
}

export interface GitHubPrClient {
  fetchPullRequest(pr: ParsedPrUrl, token?: string): Promise<GitHubPrFetchResult>;
  fetchRepository?(repo: ParsedRepoUrl, token?: string): Promise<GitHubPrFetchResult>;
  listUserRepos?(token: string): Promise<GitHubRepoSummary[]>;
  validateTokenScopes?(token: string): Promise<GitHubTokenValidationResult>;
  postPrReviewComments?(
    pr: ParsedPrUrl,
    token: string,
    comments: GitHubReviewCommentInput[],
  ): Promise<GitHubPostReviewResult>;
}
