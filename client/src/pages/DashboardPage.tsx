import { useCallback, useEffect, useState, type ChangeEvent, type SyntheticEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { ReviewRunDto } from '../types/runs';

const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_FILE_BYTES = 200 * 1024;

interface SelectedUploadFile {
  path: string;
  content: string;
  byteLength: number;
}

interface ConnectedRepoDto {
  id: number;
  fullName: string;
  htmlUrl: string;
  private: boolean;
  defaultBranch: string;
}

function StatusPill({ status }: { status: string }) {
  const styles =
    status === 'completed'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : status === 'failed'
        ? 'bg-red-50 text-red-800 border-red-200'
        : 'bg-indigo-50 text-indigo-800 border-indigo-200';

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles}`}
    >
      {status}
    </span>
  );
}

export function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'github_pr' | 'upload'>('github_pr');
  const [prUrl, setPrUrl] = useState('');
  const [files, setFiles] = useState<SelectedUploadFile[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [runs, setRuns] = useState<ReviewRunDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [runsLoading, setRunsLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);

  const [ctoPrompt, setCtoPrompt] = useState('');
  const [ctoSubmitting, setCtoSubmitting] = useState(false);
  const [ctoError, setCtoError] = useState<string | null>(null);

  const [githubConnected, setGithubConnected] = useState(false);
  const [repos, setRepos] = useState<ConnectedRepoDto[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [connectToken, setConnectToken] = useState('');
  const [connectingGithub, setConnectingGithub] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const fetchRuns = useCallback(async (cursor?: string) => {
    if (cursor) {
      setLoadingMore(true);
    } else {
      setRunsLoading(true);
    }
    setRunsError(null);
    try {
      const qs = cursor ? `?limit=10&cursor=${encodeURIComponent(cursor)}` : '?limit=10';
      const res = await apiRequest<{ runs: ReviewRunDto[]; nextCursor: string | null }>(
        `/api/runs${qs}`,
      );
      setRuns((prev) => (cursor ? [...prev, ...res.runs] : res.runs));
      setNextCursor(res.nextCursor);
    } catch (err) {
      setRunsError(err instanceof Error ? err.message : 'Failed to load past runs.');
    } finally {
      setRunsLoading(false);
      setLoadingMore(false);
    }
  }, []);

  const fetchRepos = useCallback(async () => {
    setReposLoading(true);
    setConnectError(null);
    try {
      const res = await apiRequest<{ connected: boolean; repos: ConnectedRepoDto[] }>(
        '/api/github/repos',
      );
      setGithubConnected(res.connected);
      setRepos(res.repos);
    } catch {
      setGithubConnected(false);
      setRepos([]);
    } finally {
      setReposLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRuns();
    void fetchRepos();
  }, [fetchRuns, fetchRepos]);

  async function handleConnectGithub(): Promise<void> {
    const trimmed = connectToken.trim();
    if (!trimmed || connectingGithub) {
      return;
    }
    setConnectError(null);
    setConnectingGithub(true);
    try {
      await apiRequest('/api/github/token', {
        method: 'POST',
        body: { token: trimmed },
      });
      setConnectToken('');
      await fetchRepos();
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Unable to connect GitHub.');
    } finally {
      setConnectingGithub(false);
    }
  }

  async function handleFileSelection(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    setSubmitError(null);
    const selected = Array.from(e.target.files ?? []);
    if (selected.length === 0) {
      return;
    }

    if (selected.length > MAX_UPLOAD_FILES) {
      setSubmitError(`Select at most ${String(MAX_UPLOAD_FILES)} files per review.`);
      return;
    }

    const loaded: SelectedUploadFile[] = [];
    for (const file of selected) {
      if (file.size > MAX_UPLOAD_FILE_BYTES) {
        setSubmitError(`"${file.name}" exceeds the 200 KB per-file limit.`);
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

  async function handleStartReview(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);

    try {
      const payload =
        mode === 'github_pr'
          ? { sourceType: 'github_pr' as const, prUrl: prUrl.trim() }
          : {
              sourceType: 'upload' as const,
              files: files.map((f) => ({ path: f.path, content: f.content })),
            };

      const res = await apiRequest<{ run: ReviewRunDto }>('/api/runs', {
        method: 'POST',
        body: payload,
      });
      void navigate(`/runs/${res.run.id}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not start review.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStartCtoPlan(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (ctoPrompt.trim().length < 5) {
      return;
    }
    setCtoError(null);
    setCtoSubmitting(true);
    try {
      const res = await apiRequest<{ session: { id: string } }>('/api/cto/sessions', {
        method: 'POST',
        body: {
          prompt: ctoPrompt.trim(),
          sourceType: 'none',
        },
      });
      setCtoPrompt('');
      void navigate(`/cto/${res.session.id}`);
    } catch (err) {
      setCtoError(err instanceof Error ? err.message : 'Could not start AI CTO session.');
    } finally {
      setCtoSubmitting(false);
    }
  }

  const canSubmit =
    !submitting && (mode === 'github_pr' ? prUrl.trim().length > 0 : files.length > 0);

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50/80 via-white to-white p-5 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-indigo-700">
              AI CTO Orchestrator
            </p>
            <h2 className="mt-1 text-2xl font-bold text-slate-900">
              AI CTO Chat Box &amp; Team Work Splitter
            </h2>
            <p className="mt-1 text-base text-slate-600">
              Describe any feature or engineering problem and automatically split tasks across
              Frontend, Backend, Database, API Keys, Testing, Deployment &amp; Versioning, and Bugs.
            </p>
          </div>
          <Link
            to="/cto"
            className="rounded-xl border border-indigo-300 bg-white px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
          >
            Open AI CTO Workspace
          </Link>
        </div>

        <form onSubmit={(e) => void handleStartCtoPlan(e)} className="mt-4 space-y-3">
          <label htmlFor="quick-cto-chat" className="block text-sm font-medium text-slate-900">
            Ask AI CTO what to build or fix
          </label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              id="quick-cto-chat"
              type="text"
              minLength={5}
              value={ctoPrompt}
              onChange={(e) => {
                setCtoPrompt(e.target.value);
              }}
              placeholder="e.g., Build multi-tenant Stripe billing with Postgres RLS, tests, and deployment plan..."
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
            <button
              type="submit"
              disabled={ctoSubmitting || ctoPrompt.trim().length < 5}
              className="rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-300"
            >
              {ctoSubmitting ? 'Dividing work...' : 'Ask AI CTO'}
            </button>
          </div>
          {ctoError && (
            <p role="alert" className="text-sm text-red-700">
              {ctoError}
            </p>
          )}
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Start a code review</h1>
            <p className="mt-1 text-base text-slate-600">
              Signed in as <strong className="text-slate-900">{user?.email}</strong>. Nothing is
              ever posted to GitHub without your approval.
            </p>
          </div>
          <Link
            to="/settings"
            className="text-sm font-medium text-indigo-700 underline hover:text-indigo-900"
          >
            GitHub token &amp; Settings
          </Link>
        </div>

        <div
          role="tablist"
          aria-label="Review source"
          className="mt-6 inline-flex w-full rounded-xl border border-slate-200 bg-slate-100 p-1 sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-label="Paste a GitHub PR URL"
            aria-selected={mode === 'github_pr'}
            onClick={() => {
              setMode('github_pr');
              setSubmitError(null);
            }}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold transition sm:flex-none ${
              mode === 'github_pr'
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-slate-700 hover:text-slate-900'
            }`}
          >
            Paste a GitHub Repo or PR URL
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'upload'}
            onClick={() => {
              setMode('upload');
              setSubmitError(null);
            }}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold transition sm:flex-none ${
              mode === 'upload'
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-slate-700 hover:text-slate-900'
            }`}
          >
            Upload files
          </button>
        </div>

        <form onSubmit={(e) => void handleStartReview(e)} className="mt-5 space-y-4">
          {mode === 'github_pr' ? (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="pr-url-input"
                  className="block text-base font-medium text-slate-900"
                >
                  GitHub Repository or Pull Request URL
                </label>
                <input
                  id="pr-url-input"
                  type="url"
                  placeholder="https://github.com/owner/repo or https://github.com/owner/repo/pull/123"
                  value={prUrl}
                  onChange={(e) => {
                    setPrUrl(e.target.value);
                  }}
                  required
                  className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                />
                <p className="mt-1.5 text-sm text-slate-600">
                  Paste any repository URL to review the repo and check for open pull requests, or
                  paste a specific PR URL.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">GitHub Connector</h3>
                    <p className="text-xs text-slate-600">
                      {githubConnected
                        ? 'Select one of your GitHub repositories to add it directly for review.'
                        : 'Connect a GitHub Personal Access Token to list and add your repositories directly.'}
                    </p>
                  </div>
                  {githubConnected ? (
                    <button
                      type="button"
                      onClick={() => void fetchRepos()}
                      disabled={reposLoading}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      {reposLoading ? 'Refreshing...' : 'Refresh repos'}
                    </button>
                  ) : null}
                </div>

                {githubConnected ? (
                  repos.length > 0 ? (
                    <div className="mt-3 max-h-44 space-y-1.5 overflow-y-auto pr-1">
                      {repos.map((repo) => (
                        <button
                          key={repo.id}
                          type="button"
                          onClick={() => {
                            setPrUrl(repo.htmlUrl);
                            setSubmitError(null);
                          }}
                          className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                            prUrl === repo.htmlUrl
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-900'
                              : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300'
                          }`}
                        >
                          <span className="truncate font-medium">{repo.fullName}</span>
                          <span className="ml-2 shrink-0 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                            {repo.private ? 'Private' : 'Public'} &middot; {repo.defaultBranch}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-slate-600">
                      {reposLoading
                        ? 'Loading repositories...'
                        : 'No repositories found for this token.'}
                    </p>
                  )
                ) : (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="password"
                      value={connectToken}
                      onChange={(e) => {
                        setConnectToken(e.target.value);
                      }}
                      placeholder="ghp_... or github_pat_..."
                      aria-label="GitHub Personal Access Token"
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleConnectGithub()}
                      disabled={connectingGithub || connectToken.trim().length < 10}
                      className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {connectingGithub ? 'Connecting...' : 'Connect GitHub'}
                    </button>
                  </div>
                )}

                {connectError ? (
                  <p role="alert" className="mt-2 text-xs text-red-700">
                    {connectError}
                  </p>
                ) : null}

                <p className="mt-2 text-xs text-slate-500">
                  You can also manage your encrypted token in{' '}
                  <Link to="/settings" className="font-medium text-indigo-700 underline">
                    Settings
                  </Link>
                  .
                </p>
              </div>
            </div>
          ) : (
            <div>
              <label
                htmlFor="upload-files-input"
                className="block text-base font-medium text-slate-900"
              >
                Upload files (up to 10 files, 200 KB each)
              </label>
              <input
                id="upload-files-input"
                type="file"
                multiple
                onChange={(e) => void handleFileSelection(e)}
                className="mt-2 block w-full rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-700 file:mr-4 file:rounded-lg file:border-0 file:bg-indigo-600 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-indigo-700"
              />
              {files.length > 0 ? (
                <ul className="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-slate-50">
                  {files.map((f) => (
                    <li
                      key={f.path}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                    >
                      <span className="truncate font-mono text-slate-800">{f.path}</span>
                      <span className="shrink-0 text-slate-500">
                        {String(Math.ceil(f.byteLength / 1024))} KB
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}

          {submitError ? (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {submitError}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={!canSubmit}
            className="w-full rounded-xl bg-indigo-600 px-6 py-3 text-base font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            {submitting ? 'Starting review...' : 'Start review'}
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-xl font-semibold text-slate-900">Past runs</h2>
          <button
            type="button"
            onClick={() => void fetchRuns()}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Refresh
          </button>
        </div>

        {runsLoading ? (
          <p role="status" className="mt-4 text-base text-slate-600">
            Loading past runs...
          </p>
        ) : runsError ? (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            <span>{runsError}</span>
            <button
              type="button"
              onClick={() => void fetchRuns()}
              className="rounded-lg bg-white px-3 py-1.5 font-semibold text-red-800 shadow-sm ring-1 ring-red-300 hover:bg-red-100"
            >
              Retry
            </button>
          </div>
        ) : runs.length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-base text-slate-600">
            No review runs yet. Paste a GitHub PR URL or upload files above to start.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
              {runs.map((run) => (
                <li key={run.id} className="p-4 transition hover:bg-slate-50">
                  <Link
                    to={`/runs/${run.id}`}
                    className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-base font-medium text-indigo-700">
                        {run.sourceRef}
                      </p>
                      <p className="text-sm text-slate-500">
                        {run.sourceType === 'github_pr' ? 'GitHub PR' : 'Uploaded files'} ·{' '}
                        {new Date(run.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <StatusPill status={run.status} />
                  </Link>
                </li>
              ))}
            </ul>

            {nextCursor ? (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchRuns(nextCursor)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                {loadingMore ? 'Loading more...' : 'Load more runs'}
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
