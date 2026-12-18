export type StepKind = 'plan' | 'tool_call' | 'observation' | 'error' | 'final';

export interface RunStepDto {
  id?: string;
  seq: number;
  kind: StepKind;
  payload: Record<string, unknown>;
  createdAt?: string;
}

export type FindingStatus = 'pending' | 'approved' | 'rejected' | 'posted';

export interface FindingDto {
  id: string;
  runId: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  severity: string;
  title: string;
  explanation: string;
  suggestedFix: string | null;
  evidenceSnippet: string;
  verified: boolean;
  status: FindingStatus;
  createdAt: string;
}

export interface ReviewRunDto {
  id: string;
  sourceType: 'github_pr' | 'upload';
  sourceRef: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
  runSteps?: RunStepDto[];
  findings?: FindingDto[];
}

export interface PostPreviewResponse {
  confirmationRequired: true;
  targetPrUrl: string;
  count: number;
  preview: Array<{
    findingId: string;
    filePath: string;
    lineStart: number;
    lineEnd: number;
    severity: string;
    title: string;
    commentBody: string;
  }>;
}

export interface PostConfirmedResponse {
  confirmationRequired: false;
  postedCount: number;
  alreadyPosted: boolean;
  githubReviewId?: number;
  githubReviewUrl?: string;
  postedFindingIds: string[];
}
