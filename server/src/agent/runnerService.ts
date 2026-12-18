import {
  InMemoryRunner,
  getFunctionCalls,
  getFunctionResponses,
  isFinalResponse,
  stringifyContent,
  type BaseLlm,
  type Event,
} from '@google/adk';
import type { Prisma } from '@prisma/client';
import type { AppEnv } from '../config/env.js';
import { decryptSecret } from '../lib/crypto.js';
import type { DbClient } from '../lib/prisma.js';
import type { DailyGeminiQuota } from '../lib/quota.js';
import { redactSecrets, redactText } from './redactor.js';
import { createReviewAgent } from './reviewAgent.js';
import { parseGitHubTargetUrl } from './githubClient.js';
import { createReviewTools } from './tools.js';
import {
  MAX_LLM_CALLS_PER_RUN,
  MAX_TOKENS_PER_RUN,
  type GitHubPrClient,
  type RunWorkspace,
  type TraceEventRecord,
  type TraceStepKind,
  type WorkspaceFile,
} from './types.js';

export type StreamFrame =
  | { type: 'step'; step: TraceEventRecord }
  | { type: 'done'; status: 'completed' | 'failed' }
  | { type: 'shutdown' };

type Subscriber = (frame: StreamFrame) => void;

export class RunStreamManager {
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  subscribe(runId: string, listener: Subscriber): () => void {
    let set = this.subscribers.get(runId);
    if (!set) {
      set = new Set();
      this.subscribers.set(runId, set);
    }
    set.add(listener);
    return () => {
      const current = this.subscribers.get(runId);
      if (current) {
        current.delete(listener);
        if (current.size === 0) {
          this.subscribers.delete(runId);
        }
      }
    };
  }

  publish(runId: string, frame: StreamFrame): void {
    const set = this.subscribers.get(runId);
    if (!set) {
      return;
    }
    for (const listener of set) {
      listener(frame);
    }
  }

  closeAll(): void {
    for (const set of this.subscribers.values()) {
      for (const listener of set) {
        listener({ type: 'shutdown' });
      }
    }
    this.subscribers.clear();
  }
}

export interface ExecuteReviewRunOptions {
  runId: string;
  userId: string;
  sourceType: 'github_pr' | 'upload';
  sourceRef: string;
  initialFiles?: Map<string, WorkspaceFile>;
  db: DbClient;
  env: AppEnv;
  githubClient: GitHubPrClient;
  streamManager?: RunStreamManager;
  model?: string | BaseLlm;
  githubTokenOverride?: string;
  dailyQuota?: DailyGeminiQuota;
}

/**
 * Resolves the user's decrypted GitHub PAT from github_credentials (strictly filtered by userId).
 */
async function resolveUserGitHubToken(
  db: DbClient,
  env: AppEnv,
  userId: string,
): Promise<string | undefined> {
  const creds = await db.githubCredential.findMany({
    where: { userId },
    select: { encryptedToken: true, iv: true, authTag: true },
  });
  const first = creds[0];
  if (!first) {
    return undefined;
  }
  return decryptSecret(
    {
      encryptedToken: first.encryptedToken,
      iv: first.iv,
      authTag: first.authTag,
    },
    env.ENCRYPTION_KEY,
    userId,
  );
}

function estimateEventTokens(event: Event): number {
  const usageTotal = event.usageMetadata?.totalTokenCount;
  if (typeof usageTotal === 'number' && usageTotal > 0) {
    return usageTotal;
  }
  const textLen = stringifyContent(event).length;
  return textLen > 0 ? Math.ceil(textLen / 4) : 0;
}

/**
 * Converts a raw ADK Event into zero or more normalized trace entries before persistence.
 */
function mapAdkEventToTraceEntries(
  event: Event,
  workspace: RunWorkspace,
): Array<{ kind: TraceStepKind; payload: Record<string, unknown> }> {
  const entries: Array<{ kind: TraceStepKind; payload: Record<string, unknown> }> = [];

  for (const call of getFunctionCalls(event)) {
    if (call.name === 'create_plan') {
      entries.push({
        kind: 'plan',
        payload: {
          tool: call.name,
          args: call.args ?? {},
        },
      });
    } else {
      entries.push({
        kind: 'tool_call',
        payload: {
          id: call.id ?? null,
          tool: call.name,
          args: call.args ?? {},
        },
      });
    }
  }

  for (const resp of getFunctionResponses(event)) {
    entries.push({
      kind: 'observation',
      payload: {
        id: resp.id ?? null,
        tool: resp.name,
        response: resp.response ?? {},
      },
    });
  }

  if (event.errorCode || event.errorMessage) {
    entries.push({
      kind: 'error',
      payload: {
        errorCode: event.errorCode ?? 'UNKNOWN',
        errorMessage: event.errorMessage ?? 'Model error',
      },
    });
  }

  if (isFinalResponse(event)) {
    const text = stringifyContent(event).trim();
    entries.push({
      kind: 'final',
      payload: {
        summary: text,
        toolCallCount: workspace.toolCallCount,
        totalTokens: workspace.totalTokens,
        skippedFiles: workspace.skippedFiles,
      },
    });
  }

  return entries;
}

/**
 * Executes a PR review agent run via @google/adk InMemoryRunner, persists trace steps, and streams over SSE.
 */
export async function executeReviewRun(
  options: ExecuteReviewRunOptions,
): Promise<{ status: 'completed' | 'failed'; steps: TraceEventRecord[] }> {
  const {
    runId,
    userId,
    sourceType,
    sourceRef,
    initialFiles,
    db,
    env,
    githubClient,
    streamManager,
    model,
    githubTokenOverride,
    dailyQuota,
  } = options;

  const githubToken = githubTokenOverride ?? (await resolveUserGitHubToken(db, env, userId));
  const extraSecrets = [env.GEMINI_API_KEY, env.JWT_SECRET, env.ENCRYPTION_KEY];
  if (githubToken) {
    extraSecrets.push(githubToken);
  }

  const workspace: RunWorkspace = {
    runId,
    userId,
    sourceType,
    sourceRef,
    files: initialFiles ? new Map(initialFiles) : new Map<string, WorkspaceFile>(),
    skippedFiles: [],
    planSteps: [],
    toolCallCount: 0,
    totalTokens: 0,
  };

  const tools = createReviewTools({
    workspace,
    db,
    githubClient,
    githubToken,
  });

  const agent = createReviewAgent({ tools, model: model ?? env.GEMINI_MODEL });
  const runner = new InMemoryRunner({
    agent,
    appName: 'pr-review-copilot',
  });

  const recordedSteps: TraceEventRecord[] = [];
  let seq = 0;

  async function appendStep(
    kind: TraceStepKind,
    rawPayload: Record<string, unknown>,
  ): Promise<void> {
    seq += 1;
    const redactedPayload = redactSecrets(rawPayload, extraSecrets) as Record<string, unknown>;
    await db.runStep.create({
      data: {
        runId,
        seq,
        kind,
        payload: redactedPayload as Prisma.InputJsonValue,
      },
    });
    const record: TraceEventRecord = { seq, kind, payload: redactedPayload };
    recordedSteps.push(record);
    streamManager?.publish(runId, { type: 'step', step: record });
  }

  await db.reviewRun.updateMany({
    where: { id: runId, userId },
    data: { status: 'running' },
  });

  const abortController = new AbortController();

  try {
    await runner.sessionService.createSession({
      appName: runner.appName,
      userId,
      sessionId: runId,
    });

    const isRepoTarget =
      sourceType === 'github_pr' && parseGitHubTargetUrl(sourceRef).kind === 'repo';
    const userPrompt =
      sourceType === 'github_pr'
        ? isRepoTarget
          ? `Review GitHub Repository: ${sourceRef}. Start with create_plan, then call fetch_pr_diff with "${sourceRef}" to load repository files and check if there are any open pull requests, inspect the files, and propose verified findings.`
          : `Review GitHub Pull Request: ${sourceRef}. Start with create_plan, then fetch_pr_diff, inspect the files, and propose verified findings.`
        : `Review the uploaded code files (${sourceRef}). Start with create_plan, inspect the files with read_file/search_code, and propose verified findings.`;

    for await (const event of runner.runAsync({
      userId,
      sessionId: runId,
      newMessage: {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
      runConfig: {
        maxLlmCalls: MAX_LLM_CALLS_PER_RUN,
      },
      abortSignal: abortController.signal,
    })) {
      if (event.author && event.author !== 'user') {
        dailyQuota?.recordCalls(1);
      }
      workspace.totalTokens += estimateEventTokens(event);
      if (workspace.totalTokens > MAX_TOKENS_PER_RUN) {
        abortController.abort();
        await appendStep('error', {
          message: `Token budget exceeded (${String(MAX_TOKENS_PER_RUN)} tokens max).`,
        });
        await db.reviewRun.updateMany({
          where: { id: runId, userId },
          data: { status: 'failed' },
        });
        streamManager?.publish(runId, { type: 'done', status: 'failed' });
        return { status: 'failed', steps: recordedSteps };
      }

      const entries = mapAdkEventToTraceEntries(event, workspace);
      for (const entry of entries) {
        await appendStep(entry.kind, entry.payload);
      }
    }

    await db.reviewRun.updateMany({
      where: { id: runId, userId },
      data: { status: 'completed' },
    });
    streamManager?.publish(runId, { type: 'done', status: 'completed' });
    return { status: 'completed', steps: recordedSteps };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Review agent execution failed';
    await appendStep('error', {
      message: redactText(rawMsg, extraSecrets),
    });
    await db.reviewRun.updateMany({
      where: { id: runId, userId },
      data: { status: 'failed' },
    });
    streamManager?.publish(runId, { type: 'done', status: 'failed' });
    return { status: 'failed', steps: recordedSteps };
  } finally {
    await runner.close();
  }
}
