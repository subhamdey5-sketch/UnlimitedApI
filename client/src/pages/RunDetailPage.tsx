import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { apiUrl } from '../api/url';
import type {
  FindingDto,
  PostConfirmedResponse,
  PostPreviewResponse,
  ReviewRunDto,
  RunStepDto,
} from '../types/runs';

type HighLevelStatus = 'running' | 'waiting for you' | 'done';

const POLL_INTERVAL_MS = 1500;
const SSE_HANDSHAKE_TIMEOUT_MS = 4000;

function computeHighLevelStatus(run: ReviewRunDto, findings: FindingDto[]): HighLevelStatus {
  if (run.status === 'queued' || run.status === 'running') {
    return 'running';
  }
  const hasPending = findings.some((f) => f.status === 'pending' && f.verified);
  const hasUnpostedApproved =
    run.sourceType === 'github_pr' && findings.some((f) => f.status === 'approved' && f.verified);
  if (run.status === 'completed' && (hasPending || hasUnpostedApproved)) {
    return 'waiting for you';
  }
  return 'done';
}

function severityBadgeClass(severity: string): string {
  switch (severity.toLowerCase()) {
    case 'critical':
      return 'border-red-300 bg-red-50 text-red-900';
    case 'high':
      return 'border-orange-300 bg-orange-50 text-orange-900';
    case 'medium':
      return 'border-amber-300 bg-amber-50 text-amber-900';
    case 'low':
      return 'border-slate-300 bg-slate-100 text-slate-800';
    default:
      return 'border-indigo-200 bg-indigo-50 text-indigo-800';
  }
}

function summarizeObservation(payload: Record<string, unknown>): string {
  const tool = typeof payload['tool'] === 'string' ? payload['tool'] : 'tool';
  const response = payload['response'];
  if (response && typeof response === 'object') {
    const rec = response as Record<string, unknown>;
    if (typeof rec['error'] === 'string') {
      return `${tool}: ${rec['error']}`;
    }
    if (typeof rec['reason'] === 'string') {
      return `${tool}: ${rec['reason']}`;
    }
    if (tool === 'propose_finding') {
      return rec['verified'] === true
        ? 'Verified against real source lines and saved.'
        : 'Flagged as unverified (rejected).';
    }
    if (tool === 'fetch_pr_diff' && Array.isArray(rec['files'])) {
      const skipped = Array.isArray(rec['skippedFiles']) ? rec['skippedFiles'].length : 0;
      return `Fetched ${String(rec['files'].length)} file(s)${skipped > 0 ? ` (${String(skipped)} skipped)` : ''}.`;
    }
    if (tool === 'read_file' && typeof rec['path'] === 'string') {
      const start = typeof rec['startLine'] === 'number' ? String(rec['startLine']) : '?';
      const end = typeof rec['endLine'] === 'number' ? String(rec['endLine']) : '?';
      return `Read ${rec['path']} (lines ${start}-${end}).`;
    }
    if (tool === 'search_code' && Array.isArray(rec['matches'])) {
      return `Found ${String(rec['matches'].length)} match(es).`;
    }
    if (tool === 'create_plan') {
      return 'Plan recorded.';
    }
  }
  return `${tool} completed.`;
}

function TraceStepItem({ step }: { step: RunStepDto }) {
  const payload = step.payload;

  if (step.kind === 'plan') {
    const args = (payload['args'] as Record<string, unknown> | undefined) ?? {};
    const steps = Array.isArray(args['steps'])
      ? args['steps'].filter((s): s is string => typeof s === 'string')
      : [];
    return (
      <li className="relative pl-6">
        <span
          aria-hidden="true"
          className="absolute left-0 top-1.5 h-3 w-3 rounded-full bg-indigo-600 ring-4 ring-indigo-50"
        />
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-800">Plan</p>
          {steps.length > 0 ? (
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-800">
              {steps.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ol>
          ) : (
            <p className="mt-1 text-sm text-slate-700">Creating review plan...</p>
          )}
        </div>
      </li>
    );
  }

  if (step.kind === 'tool_call') {
    const toolName = typeof payload['tool'] === 'string' ? payload['tool'] : 'tool';
    const args = payload['args'] ?? {};
    return (
      <li className="relative pl-6">
        <span
          aria-hidden="true"
          className="absolute left-0 top-1.5 h-3 w-3 rounded-full bg-slate-400 ring-4 ring-slate-100"
        />
        <details className="rounded-xl border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer text-sm font-medium text-slate-900">
            Tool call:{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{toolName}</code>
          </summary>
          <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-50 p-2 text-xs text-slate-800">
            {JSON.stringify(args, null, 2)}
          </pre>
        </details>
      </li>
    );
  }

  if (step.kind === 'observation') {
    const summary = summarizeObservation(payload);
    const hasRetryOrError =
      summary.toLowerCase().includes('error') ||
      summary.toLowerCase().includes('rejected') ||
      summary.toLowerCase().includes('skipped');
    return (
      <li className="relative pl-6">
        <span
          aria-hidden="true"
          className={`absolute left-0 top-1.5 h-3 w-3 rounded-full ring-4 ${
            hasRetryOrError ? 'bg-amber-500 ring-amber-50' : 'bg-emerald-500 ring-emerald-50'
          }`}
        />
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Observation
          </span>
          <p className="mt-0.5 break-words">{summary}</p>
        </div>
      </li>
    );
  }

  if (step.kind === 'error') {
    const msg =
      typeof payload['message'] === 'string'
        ? payload['message']
        : typeof payload['errorMessage'] === 'string'
          ? payload['errorMessage']
          : 'An error occurred during execution.';
    return (
      <li className="relative pl-6">
        <span
          aria-hidden="true"
          className="absolute left-0 top-1.5 h-3 w-3 rounded-full bg-red-600 ring-4 ring-red-50"
        />
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          <span className="inline-block rounded bg-red-100 px-2 py-0.5 text-xs font-semibold uppercase text-red-800">
            Error / Retry
          </span>
          <p className="mt-1 break-words">{msg}</p>
        </div>
      </li>
    );
  }

  // final
  const summary =
    typeof payload['summary'] === 'string' && payload['summary'].length > 0
      ? payload['summary']
      : 'Review completed.';
  return (
    <li className="relative pl-6">
      <span
        aria-hidden="true"
        className="absolute left-0 top-1.5 h-3 w-3 rounded-full bg-indigo-700 ring-4 ring-indigo-100"
      />
      <div className="rounded-xl border border-indigo-200 bg-white p-3 text-sm text-slate-900 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
          Final summary
        </p>
        <p className="mt-1 whitespace-pre-wrap break-words">{summary}</p>
      </div>
    </li>
  );
}

export function RunDetailPage() {
  const { id } = useParams<{ id: string }>();

  const [run, setRun] = useState<ReviewRunDto | null>(null);
  const [steps, setSteps] = useState<RunStepDto[]>([]);
  const [findings, setFindings] = useState<FindingDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamEpoch, setStreamEpoch] = useState(0);
  const latestSeqRef = useRef(0);

  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [findingError, setFindingError] = useState<string | null>(null);

  const [postPreview, setPostPreview] = useState<PostPreviewResponse | null>(null);
  const [postBusy, setPostBusy] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [postResult, setPostResult] = useState<PostConfirmedResponse | null>(null);

  const loadRun = useCallback(async () => {
    if (!id) {
      setLoadError('Missing review run ID.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<{ run: ReviewRunDto }>(`/api/runs/${encodeURIComponent(id)}`);
      const loadedSteps = res.run.runSteps ?? [];
      latestSeqRef.current = loadedSteps.reduce((max, s) => (s.seq > max ? s.seq : max), 0);
      setRun(res.run);
      setSteps(loadedSteps);
      setFindings(res.run.findings ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load review run.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadRun();
  }, [loadRun]);

  const runStatus = run?.status;

  // Live SSE subscription while run is queued or running, with automatic 1.5s polling fallback
  useEffect(() => {
    if (!id || (runStatus !== 'queued' && runStatus !== 'running')) {
      return;
    }

    const abortController = new AbortController();
    const isCancelled = (): boolean => abortController.signal.aborted;
    let pollTimer: number | undefined;
    let openTimer: number | undefined;
    let source: EventSource | null = null;

    const mergeSteps = (incoming: RunStepDto[]) => {
      if (incoming.length === 0) {
        return;
      }
      setSteps((prev) => {
        const seen = new Set(prev.map((s) => s.seq));
        const added = incoming.filter((s) => !seen.has(s.seq));
        if (added.length === 0) {
          return prev;
        }
        const next = [...prev, ...added].sort((a, b) => a.seq - b.seq);
        const maxSeq = next[next.length - 1]?.seq ?? 0;
        if (maxSeq > latestSeqRef.current) {
          latestSeqRef.current = maxSeq;
        }
        return next;
      });
    };

    const startPolling = (notice: string) => {
      if (isCancelled() || pollTimer !== undefined) {
        return;
      }
      setStreamError(notice);

      const pollOnce = async () => {
        if (isCancelled()) {
          return;
        }
        try {
          const data = await apiRequest<{ status: ReviewRunDto['status']; steps: RunStepDto[] }>(
            `/api/runs/${encodeURIComponent(id)}/steps?after=${String(latestSeqRef.current)}`,
          );
          if (isCancelled()) {
            return;
          }
          mergeSteps(data.steps);
          if (data.status === 'completed' || data.status === 'failed') {
            if (pollTimer !== undefined) {
              window.clearInterval(pollTimer);
              pollTimer = undefined;
            }
            setStreamError(null);
            await loadRun();
          }
        } catch {
          // Keep polling on transient errors until next tick or user retry
        }
      };

      void pollOnce();
      pollTimer = window.setInterval(() => {
        void pollOnce();
      }, POLL_INTERVAL_MS);
    };

    if (typeof EventSource === 'undefined') {
      startPolling('Live SSE unavailable; polling every 1.5s for updates.');
      return () => {
        abortController.abort();
        if (pollTimer !== undefined) {
          window.clearInterval(pollTimer);
        }
      };
    }

    setStreamError(null);
    source = new EventSource(apiUrl(`/api/runs/${encodeURIComponent(id)}/stream`), {
      withCredentials: true,
    });

    const clearOpenTimer = () => {
      if (openTimer !== undefined) {
        window.clearTimeout(openTimer);
        openTimer = undefined;
      }
    };

    openTimer = window.setTimeout(() => {
      source?.close();
      source = null;
      startPolling('Live stream delayed by proxy; polling every 1.5s for updates.');
    }, SSE_HANDSHAKE_TIMEOUT_MS);

    source.onopen = () => {
      clearOpenTimer();
    };

    const handleStep = (evt: MessageEvent<string>) => {
      clearOpenTimer();
      try {
        const parsed = JSON.parse(evt.data) as RunStepDto;
        mergeSteps([parsed]);
      } catch {
        // Ignore malformed SSE payload
      }
    };

    const handleDone = () => {
      clearOpenTimer();
      source?.close();
      source = null;
      void loadRun();
    };

    source.addEventListener('plan', handleStep);
    source.addEventListener('tool_call', handleStep);
    source.addEventListener('observation', handleStep);
    source.addEventListener('error', handleStep);
    source.addEventListener('final', handleStep);
    source.addEventListener('done', handleDone);

    source.onerror = () => {
      clearOpenTimer();
      source?.close();
      source = null;
      startPolling('Live stream interrupted; polling every 1.5s for updates.');
    };

    return () => {
      abortController.abort();
      clearOpenTimer();
      if (pollTimer !== undefined) {
        window.clearInterval(pollTimer);
      }
      source?.close();
    };
  }, [id, runStatus, streamEpoch, loadRun]);

  // Escape closes confirmation modal
  useEffect(() => {
    if (!postPreview) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !postBusy) {
        setPostPreview(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [postPreview, postBusy]);

  async function handleFindingDecision(
    findingId: string,
    status: 'approved' | 'rejected',
  ): Promise<void> {
    setFindingError(null);
    setActionBusyId(findingId);
    try {
      const res = await apiRequest<{ finding: FindingDto }>(
        `/api/findings/${encodeURIComponent(findingId)}`,
        {
          method: 'PATCH',
          body: { status },
        },
      );
      setFindings((prev) => prev.map((f) => (f.id === findingId ? res.finding : f)));
    } catch (err) {
      setFindingError(err instanceof Error ? err.message : 'Could not update finding.');
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleOpenPostModal(): Promise<void> {
    if (!id) return;
    setPostError(null);
    setPostBusy(true);
    try {
      const preview = await apiRequest<PostPreviewResponse>(
        `/api/runs/${encodeURIComponent(id)}/post`,
        {
          method: 'POST',
          body: { confirm: false },
        },
      );
      setPostPreview(preview);
    } catch (err) {
      setPostError(
        err instanceof Error ? err.message : 'Could not prepare GitHub comment preview.',
      );
    } finally {
      setPostBusy(false);
    }
  }

  async function handleConfirmPost(): Promise<void> {
    if (!id) return;
    setPostError(null);
    setPostBusy(true);
    try {
      const result = await apiRequest<PostConfirmedResponse>(
        `/api/runs/${encodeURIComponent(id)}/post`,
        {
          method: 'POST',
          body: { confirm: true },
        },
      );
      setPostResult(result);
      setPostPreview(null);
      await loadRun();
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Failed to post comments to GitHub.');
    } finally {
      setPostBusy(false);
    }
  }

  const approvedCount = useMemo(
    () => findings.filter((f) => f.status === 'approved' && f.verified).length,
    [findings],
  );

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <p role="status" className="text-base text-slate-700">
          Loading review run...
        </p>
      </div>
    );
  }

  if (loadError || !run) {
    return (
      <div
        role="alert"
        className="mx-auto max-w-xl rounded-2xl border border-red-200 bg-red-50 p-6 text-red-900"
      >
        <p className="text-base font-semibold">{loadError ?? 'Review run not found.'}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void loadRun()}
            className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-red-900 ring-1 ring-red-300 hover:bg-red-100"
          >
            Retry
          </button>
          <Link to="/dashboard" className="rounded-lg px-4 py-2 text-sm font-medium underline">
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const highLevelStatus = computeHighLevelStatus(run, findings);
  const statusPillStyle =
    highLevelStatus === 'running'
      ? 'border-indigo-200 bg-indigo-50 text-indigo-800'
      : highLevelStatus === 'waiting for you'
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : 'border-emerald-200 bg-emerald-50 text-emerald-800';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <Link to="/dashboard" className="text-sm font-medium text-indigo-700 underline">
            &larr; Back to Dashboard
          </Link>
          <h1 className="mt-1 truncate text-xl font-bold text-slate-900">{run.sourceRef}</h1>
          <p className="text-sm text-slate-600">
            {run.sourceType === 'github_pr' ? 'GitHub Pull Request' : 'Uploaded code files'} ·{' '}
            {new Date(run.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-semibold ${statusPillStyle}`}
          >
            {highLevelStatus}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* LEFT: Agent trace */}
        <section
          aria-labelledby="trace-heading"
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id="trace-heading" className="text-lg font-semibold text-slate-900">
              Agent trace
            </h2>
            {run.status === 'running' || run.status === 'queued' ? (
              <span className="text-xs font-medium text-indigo-700">Live</span>
            ) : null}
          </div>

          {streamError ? (
            <div
              role="alert"
              className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
            >
              <span>{streamError}</span>
              <button
                type="button"
                onClick={() => {
                  setStreamEpoch((n) => n + 1);
                  void loadRun();
                }}
                className="rounded-md bg-white px-2.5 py-1 text-xs font-semibold ring-1 ring-amber-300"
              >
                Retry
              </button>
            </div>
          ) : null}

          {steps.length === 0 ? (
            <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
              {run.status === 'queued' || run.status === 'running'
                ? 'Waiting for agent plan...'
                : 'No trace events recorded for this run.'}
            </p>
          ) : (
            <ol className="mt-5 space-y-4 border-l-2 border-slate-200 pl-2">
              {steps.map((step) => (
                <TraceStepItem key={step.seq} step={step} />
              ))}
            </ol>
          )}
        </section>

        {/* RIGHT: Findings */}
        <section
          aria-labelledby="findings-heading"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="findings-heading" className="text-lg font-semibold text-slate-900">
              Findings ({String(findings.length)})
            </h2>
            <button
              type="button"
              onClick={() => void loadRun()}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Refresh
            </button>
          </div>

          {findingError ? (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {findingError}
            </p>
          ) : null}

          {findings.length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-base text-slate-600">
              {run.status === 'queued' || run.status === 'running'
                ? 'Agent is inspecting code and verifying findings...'
                : 'No findings reported for this review.'}
            </p>
          ) : (
            <div className="space-y-4">
              {findings.map((finding) => {
                const lines = finding.evidenceSnippet ? finding.evidenceSnippet.split('\n') : [];
                const isPosted = finding.status === 'posted';
                const busy = actionBusyId === finding.id;

                return (
                  <article
                    key={finding.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold uppercase ${severityBadgeClass(finding.severity)}`}
                        >
                          {finding.severity}
                        </span>
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                          {finding.status}
                        </span>
                      </div>

                      {finding.verified ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                          <span aria-hidden="true">&#10003;</span> Verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                          Unverified / Flagged
                        </span>
                      )}
                    </div>

                    <h3 className="mt-2 text-base font-semibold text-slate-900">{finding.title}</h3>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                      {finding.explanation}
                    </p>

                    {finding.suggestedFix ? (
                      <div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50/50 p-3 text-sm text-slate-800">
                        <p className="text-xs font-semibold uppercase tracking-wide text-indigo-800">
                          Suggested fix
                        </p>
                        <p className="mt-1 whitespace-pre-wrap">{finding.suggestedFix}</p>
                      </div>
                    ) : null}

                    {/* EVIDENCE block */}
                    <div className="mt-3 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700">
                        <span className="truncate font-mono">{finding.filePath}</span>
                        <span>
                          Lines {String(finding.lineStart)}–{String(finding.lineEnd)}
                        </span>
                      </div>
                      {lines.length > 0 ? (
                        <pre className="overflow-x-auto p-3 text-xs leading-5 text-slate-900">
                          <code>
                            {lines.map((line, idx) => (
                              <div key={idx} className="flex gap-3 bg-amber-100/50 px-1">
                                <span className="w-8 shrink-0 select-none text-right font-mono text-slate-500">
                                  {String(finding.lineStart + idx)}
                                </span>
                                <span className="whitespace-pre font-mono">{line}</span>
                              </div>
                            ))}
                          </code>
                        </pre>
                      ) : (
                        <p className="p-3 text-xs text-slate-500">
                          No verified source lines captured.
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={
                          busy || isPosted || !finding.verified || finding.status === 'approved'
                        }
                        onClick={() => void handleFindingDecision(finding.id, 'approved')}
                        className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busy || isPosted || finding.status === 'rejected'}
                        onClick={() => void handleFindingDecision(finding.id, 'rejected')}
                        className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Bottom GitHub Publish Action Bar */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Publish to GitHub</h2>
            <p className="text-sm text-slate-600">
              {run.sourceType === 'github_pr'
                ? `${String(approvedCount)} approved, verified finding(s) ready to post.`
                : 'Uploaded-file reviews stay private and cannot be posted to a GitHub PR.'}
            </p>
          </div>
          <button
            type="button"
            disabled={run.sourceType !== 'github_pr' || approvedCount === 0 || postBusy}
            onClick={() => void handleOpenPostModal()}
            className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {postBusy ? 'Preparing...' : 'Post approved comments to GitHub'}
          </button>
        </div>

        {postError && !postPreview ? (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {postError}
          </p>
        ) : null}

        {postResult ? (
          <div
            role="status"
            className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            {postResult.alreadyPosted
              ? 'All approved findings were already posted to GitHub.'
              : `Posted ${String(postResult.postedCount)} review comment(s) to GitHub.`}
            {postResult.githubReviewUrl ? (
              <span className="ml-2 font-mono text-xs underline">{postResult.githubReviewUrl}</span>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Confirmation Modal */}
      {postPreview ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-post-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <h2 id="confirm-post-title" className="text-xl font-bold text-slate-900">
              Confirm posting to GitHub
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Target PR: <span className="font-mono text-slate-900">{postPreview.targetPrUrl}</span>
            </p>
            <p className="mt-1 text-sm text-slate-700">
              Review the exact {String(postPreview.count)} comment(s) below. Nothing is written to
              GitHub until you click Confirm.
            </p>

            <ul className="mt-4 space-y-3">
              {postPreview.preview.map((item) => (
                <li
                  key={item.findingId}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
                >
                  <p className="font-mono text-xs font-semibold text-indigo-800">
                    {item.filePath} (lines {String(item.lineStart)}–{String(item.lineEnd)})
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-slate-800">{item.commentBody}</p>
                </li>
              ))}
            </ul>

            {postError ? (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
              >
                {postError}
              </p>
            ) : null}

            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button
                type="button"
                disabled={postBusy}
                onClick={() => {
                  setPostPreview(null);
                  setPostError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={postBusy}
                onClick={() => void handleConfirmPost()}
                className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {postBusy ? 'Posting...' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
