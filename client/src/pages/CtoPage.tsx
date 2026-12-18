import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type SyntheticEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { apiUrl } from '../api/url';
import { WorkstreamProgressChart } from '../components/WorkstreamProgressChart';
import {
  CTO_CATEGORY_META,
  getCtoCategoryMeta,
  type CtoMessageDto,
  type CtoSessionDto,
  type CtoWorkstreamCategory,
  type CtoWorkstreamDto,
  type CtoWorkstreamStatus,
} from '../types/cto';

const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_FILE_BYTES = 200 * 1024;
const POLL_INTERVAL_MS = 1500;
const SSE_HANDSHAKE_TIMEOUT_MS = 4000;

interface SelectedUploadFile {
  path: string;
  content: string;
  byteLength: number;
}

const EXAMPLE_PROMPTS = [
  'Build a multi-tenant SaaS billing & webhook service with Stripe, Postgres RLS, React UI, automated tests, and Render/Vercel deployment.',
  'Design and harden user authentication with httpOnly JWT cookies, CSRF protection, rate limiting, audit logging, and password reset.',
  'Create an incident triage portal that ingests bug reports, links GitHub PRs, tracks SLOs, and alerts on-call engineers safely.',
];

function sessionStatusBadge(status: CtoSessionDto['status']): { label: string; className: string } {
  switch (status) {
    case 'completed':
      return {
        label: 'Ready',
        className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
      };
    case 'failed':
      return {
        label: 'Failed',
        className: 'border-red-200 bg-red-50 text-red-800',
      };
    case 'running':
      return {
        label: 'AI CTO orchestrating...',
        className: 'border-indigo-200 bg-indigo-50 text-indigo-800',
      };
    default:
      return {
        label: 'Queued',
        className: 'border-slate-200 bg-slate-100 text-slate-800',
      };
  }
}

function workstreamStatusBadge(status: CtoWorkstreamStatus): string {
  switch (status) {
    case 'approved':
      return 'border-indigo-200 bg-indigo-50 text-indigo-800';
    case 'done':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'rejected':
      return 'border-red-200 bg-red-50 text-red-800';
    default:
      return 'border-amber-200 bg-amber-50 text-amber-800';
  }
}

function priorityBadge(priority: string): string {
  switch (priority.toLowerCase()) {
    case 'p0':
      return 'border-red-200 bg-red-50 text-red-900';
    case 'p1':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    default:
      return 'border-slate-200 bg-slate-100 text-slate-800';
  }
}

function formatPlanMarkdown(session: CtoSessionDto, workstreams: CtoWorkstreamDto[]): string {
  const lines: string[] = [`# ${session.title}`, '', `Goal: ${session.goalPrompt}`, ''];

  for (const meta of CTO_CATEGORY_META) {
    const ws = workstreams.find((item) => item.category === meta.key);
    lines.push(`## ${meta.label}`);
    if (!ws) {
      lines.push('_Pending assignment._', '');
      continue;
    }
    lines.push(`**${ws.title}** (Status: ${ws.status})`, '', ws.summary, '');
    if (ws.tasks.length > 0) {
      lines.push('### Team Tasks');
      for (const t of ws.tasks) {
        lines.push(
          `- [${ws.status === 'done' ? 'x' : ' '}] **${t.priority.toUpperCase()} — ${t.title}**: ${t.detail} _(Acceptance: ${t.acceptanceCriteria})_`,
        );
      }
      lines.push('');
    }
    if (ws.dependencies.length > 0) {
      lines.push(`**Dependencies:** ${ws.dependencies.join(', ')}`, '');
    }
    if (ws.risks.length > 0) {
      lines.push(`**Risks & Mitigations:** ${ws.risks.join('; ')}`, '');
    }
  }

  return lines.join('\n');
}

export function CtoPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  // Session list (sidebar / recent history)
  const [sessions, setSessions] = useState<CtoSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  // Active session detail
  const [activeSession, setActiveSession] = useState<CtoSessionDto | null>(null);
  const [messages, setMessages] = useState<CtoMessageDto[]>([]);
  const [workstreams, setWorkstreams] = useState<CtoWorkstreamDto[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [streamNotice, setStreamNotice] = useState<string | null>(null);
  const latestSeqRef = useRef(0);

  // Composer for a new CTO session
  const [titleInput, setTitleInput] = useState('');
  const [promptInput, setPromptInput] = useState('');
  const [sourceType, setSourceType] = useState<'none' | 'github_pr' | 'upload'>('none');
  const [prUrl, setPrUrl] = useState('');
  const [files, setFiles] = useState<SelectedUploadFile[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Follow-up chat box for active session
  const [followUpInput, setFollowUpInput] = useState('');
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [sendingFollowUp, setSendingFollowUp] = useState(false);

  // Workstream filtering, status updates, and Markdown copy
  const [selectedCategory, setSelectedCategory] = useState<'all' | CtoWorkstreamCategory>('all');
  const [updatingWorkstreamId, setUpdatingWorkstreamId] = useState<string | null>(null);
  const [workstreamError, setWorkstreamError] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const res = await apiRequest<{ sessions: CtoSessionDto[]; nextCursor: string | null }>(
        '/api/cto/sessions?limit=20',
      );
      setSessions(res.sessions);
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : 'Failed to load CTO sessions.');
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    setSessionLoading(true);
    setSessionError(null);
    try {
      const res = await apiRequest<{ session: CtoSessionDto }>(
        `/api/cto/sessions/${encodeURIComponent(sessionId)}`,
      );
      const loadedMessages = res.session.messages ?? [];
      latestSeqRef.current = loadedMessages.reduce((max, m) => (m.seq > max ? m.seq : max), 0);
      setActiveSession(res.session);
      setMessages(loadedMessages);
      setWorkstreams(res.session.workstreams ?? []);
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Failed to load CTO session.');
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (!id) {
      setActiveSession(null);
      setMessages([]);
      setWorkstreams([]);
      setSessionError(null);
      setStreamNotice(null);
      latestSeqRef.current = 0;
      return;
    }
    void loadSessionDetail(id);
  }, [id, loadSessionDetail]);

  const sessionStatus = activeSession?.status;

  // Live SSE stream while CTO agent is queued/running, with automatic 1.5s polling fallback
  useEffect(() => {
    if (!id || (sessionStatus !== 'queued' && sessionStatus !== 'running')) {
      return;
    }

    const abortController = new AbortController();
    const isCancelled = (): boolean => abortController.signal.aborted;
    let pollTimer: number | undefined;
    let openTimer: number | undefined;
    let source: EventSource | null = null;

    const mergeMessages = (incoming: CtoMessageDto[]) => {
      if (incoming.length === 0) {
        return;
      }
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.seq));
        const added = incoming.filter((m) => !seen.has(m.seq));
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

    const mergeWorkstream = (incoming: CtoWorkstreamDto) => {
      setWorkstreams((prev) => {
        const idx = prev.findIndex((w) => w.id === incoming.id || w.category === incoming.category);
        if (idx === -1) {
          return [...prev, incoming];
        }
        const next = [...prev];
        next[idx] = incoming;
        return next;
      });
    };

    const startPolling = (notice: string) => {
      if (isCancelled() || pollTimer !== undefined) {
        return;
      }
      setStreamNotice(notice);

      const pollOnce = async () => {
        if (isCancelled()) {
          return;
        }
        try {
          const data = await apiRequest<{
            status: CtoSessionDto['status'];
            messages: CtoMessageDto[];
            workstreams: CtoWorkstreamDto[];
          }>(
            `/api/cto/sessions/${encodeURIComponent(id)}/events?after=${String(latestSeqRef.current)}`,
          );
          if (isCancelled()) {
            return;
          }
          mergeMessages(data.messages);
          if (data.workstreams.length > 0) {
            setWorkstreams(data.workstreams);
          }
          if (data.status === 'completed' || data.status === 'failed') {
            if (pollTimer !== undefined) {
              window.clearInterval(pollTimer);
              pollTimer = undefined;
            }
            setStreamNotice(null);
            await loadSessionDetail(id);
            await loadSessions();
          }
        } catch {
          // Retry on next polling tick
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

    setStreamNotice(null);
    source = new EventSource(apiUrl(`/api/cto/sessions/${encodeURIComponent(id)}/stream`), {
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

    const handleMessageEvent = (evt: MessageEvent<string>) => {
      clearOpenTimer();
      try {
        const parsed = JSON.parse(evt.data) as CtoMessageDto;
        mergeMessages([parsed]);
      } catch {
        // Ignore malformed SSE payload
      }
    };

    const handleWorkstreamEvent = (evt: MessageEvent<string>) => {
      clearOpenTimer();
      try {
        const parsed = JSON.parse(evt.data) as CtoWorkstreamDto;
        mergeWorkstream(parsed);
      } catch {
        // Ignore malformed SSE payload
      }
    };

    const handleDoneEvent = () => {
      clearOpenTimer();
      source?.close();
      source = null;
      setStreamNotice(null);
      void loadSessionDetail(id);
      void loadSessions();
    };

    source.addEventListener('message', handleMessageEvent);
    source.addEventListener('workstream', handleWorkstreamEvent);
    source.addEventListener('done', handleDoneEvent);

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
  }, [id, sessionStatus, loadSessionDetail, loadSessions]);

  async function handleFileSelection(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    setCreateError(null);
    const selected = Array.from(e.target.files ?? []);
    if (selected.length === 0) {
      return;
    }
    if (selected.length > MAX_UPLOAD_FILES) {
      setCreateError(`Select at most ${String(MAX_UPLOAD_FILES)} files per session.`);
      return;
    }

    const loaded: SelectedUploadFile[] = [];
    for (const file of selected) {
      if (file.size > MAX_UPLOAD_FILE_BYTES) {
        setCreateError(`"${file.name}" exceeds the 200 KB per-file limit.`);
        return;
      }
      const text = await file.text();
      loaded.push({
        path: file.name,
        content: text,
        byteLength: new TextEncoder().encode(text).length,
      });
    }
    setFiles(loaded);
  }

  async function handleCreateSession(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setCreateError(null);
    setCreating(true);

    try {
      const payload: Record<string, unknown> = {
        prompt: promptInput.trim(),
        sourceType,
      };
      if (titleInput.trim().length > 0) {
        payload['title'] = titleInput.trim();
      }
      if (sourceType === 'github_pr') {
        payload['prUrl'] = prUrl.trim();
      } else if (sourceType === 'upload') {
        payload['files'] = files.map((f) => ({ path: f.path, content: f.content }));
      }

      const res = await apiRequest<{ session: CtoSessionDto }>('/api/cto/sessions', {
        method: 'POST',
        body: payload,
      });

      setPromptInput('');
      setTitleInput('');
      setPrUrl('');
      setFiles([]);
      await loadSessions();
      void navigate(`/cto/${res.session.id}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not start AI CTO session.');
    } finally {
      setCreating(false);
    }
  }

  async function handleSendFollowUp(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!activeSession || followUpInput.trim().length === 0) {
      return;
    }
    setFollowUpError(null);
    setSendingFollowUp(true);

    try {
      const prompt = followUpInput.trim();
      const res = await apiRequest<{ status: string; userMessage: CtoMessageDto }>(
        `/api/cto/sessions/${encodeURIComponent(activeSession.id)}/messages`,
        {
          method: 'POST',
          body: { prompt },
        },
      );
      setFollowUpInput('');
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.seq));
        return seen.has(res.userMessage.seq) ? prev : [...prev, res.userMessage];
      });
      if (res.userMessage.seq > latestSeqRef.current) {
        latestSeqRef.current = res.userMessage.seq;
      }
      setActiveSession((prev) => (prev ? { ...prev, status: 'queued' } : prev));
    } catch (err) {
      setFollowUpError(err instanceof Error ? err.message : 'Could not send message.');
    } finally {
      setSendingFollowUp(false);
    }
  }

  async function handleWorkstreamStatus(
    workstreamId: string,
    status: CtoWorkstreamStatus,
  ): Promise<void> {
    setUpdatingWorkstreamId(workstreamId);
    setWorkstreamError(null);
    try {
      const res = await apiRequest<{ workstream: CtoWorkstreamDto }>(
        `/api/cto/workstreams/${encodeURIComponent(workstreamId)}`,
        {
          method: 'PATCH',
          body: { status },
        },
      );
      setWorkstreams((prev) => prev.map((w) => (w.id === workstreamId ? res.workstream : w)));
    } catch (err) {
      setWorkstreamError(err instanceof Error ? err.message : 'Could not update workstream.');
    } finally {
      setUpdatingWorkstreamId(null);
    }
  }

  async function handleCopyMarkdown(): Promise<void> {
    if (!activeSession) {
      return;
    }
    const md = formatPlanMarkdown(activeSession, workstreams);
    if ('clipboard' in navigator) {
      await navigator.clipboard.writeText(md);
      setCopiedNotice(true);
      window.setTimeout(() => {
        setCopiedNotice(false);
      }, 2500);
    }
  }

  const orderedCategories = useMemo(() => {
    if (selectedCategory === 'all') {
      return CTO_CATEGORY_META;
    }
    return CTO_CATEGORY_META.filter((c) => c.key === selectedCategory);
  }, [selectedCategory]);

  const canCreate =
    !creating &&
    promptInput.trim().length >= 5 &&
    (sourceType === 'none' ||
      (sourceType === 'github_pr' && prUrl.trim().length > 0) ||
      (sourceType === 'upload' && files.length > 0));

  const isTurnActive = activeSession?.status === 'queued' || activeSession?.status === 'running';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">AI CTO Workspace</h1>
          <p className="mt-1 text-base text-slate-600">
            Chat with your AI CTO to break any engineering problem into structured team sections.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {id && (
            <Link
              to="/cto"
              className="rounded-xl border border-indigo-300 bg-indigo-50 px-4 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100"
            >
              + New CTO problem
            </Link>
          )}
          <Link
            to="/dashboard"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            PR Review Dashboard
          </Link>
        </div>
      </div>

      {!id ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: New CTO Task Chat Composer */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7 lg:col-span-7">
            <h2 className="text-xl font-bold text-slate-900">
              Describe your engineering goal or problem
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              The AI CTO builds a roadmap and divides tasks across <strong>Frontend</strong>,{' '}
              <strong>Backend</strong>, <strong>Database</strong>,{' '}
              <strong>API Keys &amp; Secrets</strong>, <strong>Testing</strong>,{' '}
              <strong>Deployment &amp; Versioning</strong>, and <strong>Bugs &amp; Risks</strong>.
            </p>

            <div className="mt-4 flex flex-wrap gap-2">
              {EXAMPLE_PROMPTS.map((example, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setPromptInput(example);
                  }}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-800"
                >
                  Use example {idx + 1}
                </button>
              ))}
            </div>

            <form onSubmit={(e) => void handleCreateSession(e)} className="mt-5 space-y-4">
              <div>
                <label htmlFor="cto-title" className="block text-sm font-medium text-slate-900">
                  Plan title (optional)
                </label>
                <input
                  id="cto-title"
                  type="text"
                  maxLength={120}
                  value={titleInput}
                  onChange={(e) => {
                    setTitleInput(e.target.value);
                  }}
                  placeholder="e.g., Multi-tenant Billing & Webhook Architecture"
                  className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                />
              </div>

              <div>
                <label htmlFor="cto-prompt" className="block text-sm font-medium text-slate-900">
                  AI CTO Chat Box
                </label>
                <textarea
                  id="cto-prompt"
                  rows={5}
                  required
                  minLength={5}
                  maxLength={8000}
                  value={promptInput}
                  onChange={(e) => {
                    setPromptInput(e.target.value);
                  }}
                  placeholder="Describe the feature, product spec, bug report, or technical challenge you want divided across your engineering team..."
                  className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                />
              </div>

              <div>
                <span className="block text-sm font-medium text-slate-900">
                  Optional code context
                </span>
                <div
                  role="tablist"
                  aria-label="Optional repository context"
                  className="mt-1.5 inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100 p-1"
                >
                  {(
                    [
                      { key: 'none', label: 'Prompt only' },
                      { key: 'github_pr', label: 'Attach GitHub PR URL' },
                      { key: 'upload', label: 'Upload files' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={sourceType === tab.key}
                      onClick={() => {
                        setSourceType(tab.key);
                        setCreateError(null);
                      }}
                      className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                        sourceType === tab.key
                          ? 'bg-white text-indigo-700 shadow-sm'
                          : 'text-slate-700 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {sourceType === 'github_pr' && (
                <div>
                  <label htmlFor="cto-pr-url" className="block text-sm font-medium text-slate-900">
                    GitHub PR URL
                  </label>
                  <input
                    id="cto-pr-url"
                    type="url"
                    required
                    value={prUrl}
                    onChange={(e) => {
                      setPrUrl(e.target.value);
                    }}
                    placeholder="https://github.com/owner/repo/pull/123"
                    className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                  />
                </div>
              )}

              {sourceType === 'upload' && (
                <div>
                  <label
                    htmlFor="cto-file-upload"
                    className="block text-sm font-medium text-slate-900"
                  >
                    Upload source files (up to {MAX_UPLOAD_FILES} files, 200 KB max each)
                  </label>
                  <input
                    id="cto-file-upload"
                    type="file"
                    multiple
                    onChange={(e) => void handleFileSelection(e)}
                    className="mt-2 block w-full text-sm text-slate-700 file:mr-4 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-indigo-700 hover:file:bg-indigo-100"
                  />
                  {files.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm text-slate-700">
                      {files.map((f) => (
                        <li
                          key={f.path}
                          className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1"
                        >
                          <span className="truncate font-mono text-xs">{f.path}</span>
                          <span className="text-xs text-slate-500">
                            {Math.max(1, Math.round(f.byteLength / 1024))} KB
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {createError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                >
                  {createError}
                </div>
              )}

              <button
                type="submit"
                disabled={!canCreate}
                className="w-full rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-300 sm:w-auto"
              >
                {creating ? 'Starting AI CTO...' : 'Ask AI CTO & Divide Work'}
              </button>
            </form>
          </section>

          {/* Right: Recent AI CTO Plans */}
          <aside className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-slate-900">Recent AI CTO plans</h2>
              <button
                type="button"
                onClick={() => void loadSessions()}
                className="text-sm font-medium text-indigo-700 underline hover:text-indigo-900"
              >
                Refresh
              </button>
            </div>

            {sessionsLoading ? (
              <p className="mt-4 text-sm text-slate-600">Loading CTO sessions...</p>
            ) : sessionsError ? (
              <div
                role="alert"
                className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
              >
                <span>{sessionsError}</span>
                <button
                  type="button"
                  onClick={() => void loadSessions()}
                  className="rounded-lg border border-red-300 bg-white px-3 py-1 font-medium text-red-800"
                >
                  Retry
                </button>
              </div>
            ) : sessions.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center text-sm text-slate-600">
                No CTO sessions yet. Submit a goal on the left to split tasks across all 7 team
                sections.
              </div>
            ) : (
              <ul className="mt-4 space-y-3">
                {sessions.map((item) => {
                  const badge = sessionStatusBadge(item.status);
                  return (
                    <li key={item.id}>
                      <Link
                        to={`/cto/${item.id}`}
                        className="block rounded-xl border border-slate-200 p-3.5 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-semibold text-slate-900">{item.title}</p>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-sm text-slate-600">
                          {item.goalPrompt}
                        </p>
                        <p className="mt-2 text-xs text-slate-500">
                          {new Date(item.createdAt).toLocaleString()}
                        </p>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        </div>
      ) : sessionLoading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-base text-slate-600">
          Loading AI CTO workspace...
        </div>
      ) : sessionError || !activeSession ? (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 p-6 text-base text-red-900"
        >
          <p className="font-semibold">Unable to load CTO session</p>
          <p className="mt-1 text-sm">{sessionError ?? 'Session not found.'}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void loadSessionDetail(id)}
              className="rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800"
            >
              Retry
            </button>
            <Link to="/cto" className="rounded-xl px-4 py-2 text-sm font-medium underline">
              Back to AI CTO composer
            </Link>
          </div>
        </div>
      ) : (
        <>
          {/* Active Session Summary Bar */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h2 className="break-words text-xl font-bold text-slate-900">
                  {activeSession.title}
                </h2>
                {activeSession.sourceRef && (
                  <p className="mt-1 break-all text-xs text-slate-600">
                    Context: {activeSession.sourceRef}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${sessionStatusBadge(activeSession.status).className}`}
                >
                  {sessionStatusBadge(activeSession.status).label}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown()}
                  className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                >
                  {copiedNotice ? 'Copied Markdown!' : 'Copy Team Plan'}
                </button>
              </div>
            </div>

            {streamNotice && (
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {streamNotice}
              </p>
            )}
          </section>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* LEFT COLUMN: Interactive AI CTO Chat Box + Trace */}
            <section className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5">
              <h2 className="text-lg font-bold text-slate-900">AI CTO Chat Box</h2>
              <p className="mt-0.5 text-sm text-slate-600">
                Conversation history, tool trace, and follow-up instructions.
              </p>

              <div
                aria-live="polite"
                className="mt-4 flex-1 space-y-3 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:max-h-[38rem]"
              >
                {messages.length === 0 ? (
                  <p className="text-sm text-slate-600">Starting conversation...</p>
                ) : (
                  messages.map((msg) => {
                    if (msg.role === 'user') {
                      return (
                        <div key={msg.id} className="flex justify-end">
                          <div className="max-w-[90%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2.5 text-sm text-white shadow-sm">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-100">
                              You
                            </p>
                            <p className="mt-1 whitespace-pre-wrap break-words">{msg.content}</p>
                          </div>
                        </div>
                      );
                    }

                    if (msg.role === 'trace') {
                      return (
                        <details
                          key={msg.id}
                          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700"
                        >
                          <summary className="cursor-pointer font-medium text-slate-800">
                            {msg.content}
                          </summary>
                          {msg.payload && (
                            <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-2 text-[11px] text-slate-700">
                              {JSON.stringify(msg.payload, null, 2)}
                            </pre>
                          )}
                        </details>
                      );
                    }

                    return (
                      <div key={msg.id} className="flex justify-start">
                        <div className="max-w-[95%] rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 shadow-sm">
                          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
                            AI CTO Summary
                          </p>
                          <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">
                            {msg.content}
                          </p>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <form onSubmit={(e) => void handleSendFollowUp(e)} className="mt-4 space-y-2">
                <label htmlFor="cto-followup" className="block text-sm font-medium text-slate-900">
                  Follow up with AI CTO
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id="cto-followup"
                    type="text"
                    value={followUpInput}
                    onChange={(e) => {
                      setFollowUpInput(e.target.value);
                    }}
                    disabled={isTurnActive || sendingFollowUp}
                    placeholder={
                      isTurnActive
                        ? 'Wait for the AI CTO to finish this turn...'
                        : 'Ask to refine Database, API Keys, Bugs, or add requirements...'
                    }
                    className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 disabled:bg-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={isTurnActive || sendingFollowUp || followUpInput.trim().length === 0}
                    className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-300"
                  >
                    {sendingFollowUp ? 'Sending...' : 'Send'}
                  </button>
                </div>
                {followUpError && (
                  <p role="alert" className="text-xs text-red-700">
                    {followUpError}
                  </p>
                )}
              </form>
            </section>

            {/* RIGHT COLUMN: 7 Engineering Workstreams */}
            <section className="space-y-4 lg:col-span-7">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">
                      Team Workstreams ({workstreams.length} / 7 sections ready)
                    </h2>
                    <p className="text-sm text-slate-600">
                      Tasks divided for your engineering team by discipline.
                    </p>
                  </div>
                </div>

                <div className="mt-3">
                  <WorkstreamProgressChart workstreams={workstreams} />
                </div>

                <div
                  role="tablist"
                  aria-label="Filter team sections"
                  className="mt-3 flex flex-wrap gap-1.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedCategory === 'all'}
                    onClick={() => {
                      setSelectedCategory('all');
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                      selectedCategory === 'all'
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    All sections ({workstreams.length})
                  </button>
                  {CTO_CATEGORY_META.map((cat) => (
                    <button
                      key={cat.key}
                      type="button"
                      role="tab"
                      aria-selected={selectedCategory === cat.key}
                      onClick={() => {
                        setSelectedCategory(cat.key);
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                        selectedCategory === cat.key
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>

                {workstreamError && (
                  <p role="alert" className="mt-3 text-sm text-red-700">
                    {workstreamError}
                  </p>
                )}
              </div>

              <div className="space-y-4">
                {orderedCategories.map((cat) => {
                  const ws = workstreams.find((item) => item.category === cat.key);
                  const meta = getCtoCategoryMeta(cat.key);

                  if (!ws) {
                    return (
                      <article
                        key={cat.key}
                        className="rounded-2xl border border-dashed border-slate-300 bg-white p-5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${meta.accentClass}`}
                          >
                            {meta.label}
                          </span>
                          <span className="text-xs text-slate-500">
                            {isTurnActive ? 'AI CTO preparing tasks...' : 'Not assigned yet'}
                          </span>
                        </div>
                        <p className="mt-2 text-sm text-slate-600">{meta.teamScope}</p>
                      </article>
                    );
                  }

                  const busy = updatingWorkstreamId === ws.id;

                  return (
                    <article
                      key={ws.id}
                      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${meta.accentClass}`}
                            >
                              {meta.label}
                            </span>
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${workstreamStatusBadge(ws.status)}`}
                            >
                              {ws.status}
                            </span>
                          </div>
                          <h3 className="text-lg font-bold text-slate-900">{ws.title}</h3>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy || ws.status === 'approved'}
                            onClick={() => void handleWorkstreamStatus(ws.id, 'approved')}
                            className="rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy || ws.status === 'done'}
                            onClick={() => void handleWorkstreamStatus(ws.id, 'done')}
                            className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Mark done
                          </button>
                          <button
                            type="button"
                            disabled={busy || ws.status === 'rejected'}
                            onClick={() => void handleWorkstreamStatus(ws.id, 'rejected')}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>

                      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
                        {ws.summary}
                      </p>

                      {Array.isArray(ws.tasks) && ws.tasks.length > 0 && (
                        <div className="mt-4 space-y-2">
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Team Action Items ({ws.tasks.length})
                          </h4>
                          <ol className="space-y-2">
                            {ws.tasks.map((task, idx) => (
                              <li
                                key={idx}
                                className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-bold uppercase ${priorityBadge(task.priority)}`}
                                  >
                                    {task.priority}
                                  </span>
                                  <span className="font-semibold text-slate-900">{task.title}</span>
                                </div>
                                <p className="mt-1 whitespace-pre-wrap text-slate-700">
                                  {task.detail}
                                </p>
                                <p className="mt-1.5 text-xs text-slate-600">
                                  <strong>Done when:</strong> {task.acceptanceCriteria}
                                </p>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}

                      {Array.isArray(ws.dependencies) && ws.dependencies.length > 0 && (
                        <div className="mt-3">
                          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Dependencies:{' '}
                          </span>
                          <span className="text-xs text-slate-700">
                            {ws.dependencies.join(' • ')}
                          </span>
                        </div>
                      )}

                      {Array.isArray(ws.risks) && ws.risks.length > 0 && (
                        <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900">
                          <p className="font-semibold uppercase tracking-wide">
                            Risks &amp; Guardrails
                          </p>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            {ws.risks.map((risk, idx) => (
                              <li key={idx}>{risk}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
