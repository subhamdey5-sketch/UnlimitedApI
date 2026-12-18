import type { WorkspaceFile } from './types.js';

export const CTO_WORKSTREAM_CATEGORIES = [
  'frontend',
  'backend',
  'database',
  'api_keys',
  'testing',
  'deployment_versioning',
  'bugs',
] as const;

export type CtoWorkstreamCategory = (typeof CTO_WORKSTREAM_CATEGORIES)[number];

export type CtoWorkstreamStatus = 'pending' | 'approved' | 'rejected' | 'done';
export type CtoMessageRole = 'user' | 'cto' | 'trace';

export const CTO_WORKSTREAM_LABELS: Record<CtoWorkstreamCategory, string> = {
  frontend: 'Frontend',
  backend: 'Backend',
  database: 'Database',
  api_keys: 'API Keys & Secrets',
  testing: 'Testing',
  deployment_versioning: 'Deployment & Versioning',
  bugs: 'Bugs & Risks',
};

export const CTO_MAX_FILES = 20;
export const CTO_MAX_FILE_BYTES = 100 * 1024; // 100 KB per fetched PR file
export const CTO_MAX_READ_LINES = 150;
export const CTO_MAX_TOOL_CALLS_PER_TURN = 30;
export const CTO_MAX_LLM_CALLS_PER_TURN = 30;
export const CTO_MAX_TOKENS_PER_TURN = 120_000;

export interface CtoTaskItem {
  title: string;
  detail: string;
  priority: 'p0' | 'p1' | 'p2';
  acceptanceCriteria: string;
}

export interface CtoWorkstreamRecord {
  id: string;
  sessionId: string;
  category: CtoWorkstreamCategory;
  title: string;
  summary: string;
  tasks: CtoTaskItem[];
  dependencies: string[];
  risks: string[];
  status: CtoWorkstreamStatus;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CtoMessageRecord {
  id: string;
  sessionId: string;
  seq: number;
  role: CtoMessageRole;
  content: string;
  payload: unknown;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CtoWorkspaceState {
  sessionId: string;
  userId: string;
  sourceType: 'none' | 'github_pr' | 'upload';
  sourceRef: string;
  files: Map<string, WorkspaceFile>;
  roadmapCreated: boolean;
  roadmapOverview: string | null;
  toolCallCount: number;
  totalTokens: number;
  githubToken?: string;
  redactionSecrets: string[];
  prMetadata?: {
    title: string;
    headSha: string;
    baseSha: string;
    canonicalUrl: string;
  };
  onWorkstreamSaved?: (workstream: CtoWorkstreamRecord) => void;
}
