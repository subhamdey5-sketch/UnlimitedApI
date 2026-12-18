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

export interface CtoCategoryMeta {
  key: CtoWorkstreamCategory;
  label: string;
  teamScope: string;
  accentClass: string;
}

export const CTO_CATEGORY_META: readonly CtoCategoryMeta[] = [
  {
    key: 'frontend',
    label: 'Frontend',
    teamScope: 'UI components, routes, state, forms, accessibility',
    accentClass: 'border-sky-200 bg-sky-50 text-sky-900',
  },
  {
    key: 'backend',
    label: 'Backend',
    teamScope: 'APIs, validation, auth checks, services, rate limits',
    accentClass: 'border-indigo-200 bg-indigo-50 text-indigo-900',
  },
  {
    key: 'database',
    label: 'Database',
    teamScope: 'Tables, migrations, indexes, RLS & data isolation',
    accentClass: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  {
    key: 'api_keys',
    label: 'API Keys & Secrets',
    teamScope: 'Env vars, encryption, key rotation, client boundaries',
    accentClass: 'border-amber-200 bg-amber-50 text-amber-900',
  },
  {
    key: 'testing',
    label: 'Testing',
    teamScope: 'Unit, API integration, security & E2E checks',
    accentClass: 'border-violet-200 bg-violet-50 text-violet-900',
  },
  {
    key: 'deployment_versioning',
    label: 'Deployment & Versioning',
    teamScope: 'Hosting, CI/CD, builds, health checks & rollbacks',
    accentClass: 'border-cyan-200 bg-cyan-50 text-cyan-900',
  },
  {
    key: 'bugs',
    label: 'Bugs & Risks',
    teamScope: 'Failure modes, edge cases, bottlenecks & mitigations',
    accentClass: 'border-rose-200 bg-rose-50 text-rose-900',
  },
];

export function getCtoCategoryMeta(category: string): CtoCategoryMeta {
  return (
    CTO_CATEGORY_META.find((item) => item.key === category) ?? {
      key: 'bugs',
      label: category,
      teamScope: 'Engineering workstream',
      accentClass: 'border-slate-200 bg-slate-50 text-slate-900',
    }
  );
}

export interface CtoTaskItem {
  title: string;
  detail: string;
  priority: 'p0' | 'p1' | 'p2';
  acceptanceCriteria: string;
}

export interface CtoWorkstreamDto {
  id: string;
  sessionId: string;
  category: CtoWorkstreamCategory;
  title: string;
  summary: string;
  tasks: CtoTaskItem[];
  dependencies: string[];
  risks: string[];
  status: CtoWorkstreamStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CtoMessageDto {
  id: string;
  sessionId: string;
  seq: number;
  role: CtoMessageRole;
  content: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CtoSessionDto {
  id: string;
  userId: string;
  title: string;
  goalPrompt: string;
  sourceType: 'none' | 'github_pr' | 'upload';
  sourceRef: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
  messages?: CtoMessageDto[];
  workstreams?: CtoWorkstreamDto[];
}
