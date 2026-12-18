import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCachedCsrfToken } from '../api/client';
import { AuthProvider } from '../context/AuthContext';
import { DashboardPage } from '../pages/DashboardPage';
import { RunDetailPage } from '../pages/RunDetailPage';
import { SettingsPage } from '../pages/SettingsPage';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Dashboard, Run Detail & Settings UI', () => {
  beforeEach(() => {
    clearCachedCsrfToken();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders Dashboard error-retry, empty state, and past runs list', async () => {
    let runsAttempt = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/api/auth/me') {
        return Promise.resolve(
          jsonResponse({ user: { id: 'u1', email: 'alice@example.com', emailVerified: true } }),
        );
      }
      if (url.startsWith('/api/runs')) {
        runsAttempt += 1;
        if (runsAttempt === 1) {
          return Promise.resolve(
            jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Temporary failure' } }, 500),
          );
        }
        return Promise.resolve(
          jsonResponse({
            runs: [
              {
                id: 'run-1',
                sourceType: 'github_pr',
                sourceRef: 'https://github.com/octocat/hello-world/pull/1',
                status: 'completed',
                createdAt: '2026-12-18T10:00:00.000Z',
                updatedAt: '2026-12-18T10:01:00.000Z',
              },
            ],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthProvider>
          <DashboardPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/temporary failure/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    expect(
      await screen.findByText('https://github.com/octocat/hello-world/pull/1'),
    ).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /paste a github pr url/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /upload files/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start review/i })).toBeInTheDocument();
  });

  it('renders RunDetail trace timeline, verified evidence block, approve/reject, plain-text XSS safety, and confirmation modal before posting', async () => {
    const postCalls: Array<{ confirm: boolean }> = [];
    let currentStatus: 'pending' | 'approved' | 'rejected' | 'posted' = 'pending';

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/api/auth/csrf') {
        return Promise.resolve(jsonResponse({ csrfToken: 'csrf-123' }));
      }
      if (url === '/api/runs/run-42' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(
          jsonResponse({
            run: {
              id: 'run-42',
              sourceType: 'github_pr',
              sourceRef: 'https://github.com/octocat/hello-world/pull/42',
              status: 'completed',
              createdAt: '2026-12-18T10:00:00.000Z',
              updatedAt: '2026-12-18T10:01:00.000Z',
              runSteps: [
                {
                  seq: 1,
                  kind: 'plan',
                  payload: { args: { steps: ['Fetch PR diff', 'Inspect auth.ts'] } },
                },
                {
                  seq: 2,
                  kind: 'tool_call',
                  payload: { tool: 'read_file', args: { path: 'src/auth.ts' } },
                },
                {
                  seq: 3,
                  kind: 'observation',
                  payload: {
                    tool: 'read_file',
                    response: { path: 'src/auth.ts', startLine: 1, endLine: 3 },
                  },
                },
                {
                  seq: 4,
                  kind: 'error',
                  payload: { message: 'Transient 503 retried successfully.' },
                },
                {
                  seq: 5,
                  kind: 'final',
                  payload: { summary: 'Found 1 high severity issue.' },
                },
              ],
              findings: [
                {
                  id: 'f-1',
                  runId: 'run-42',
                  filePath: 'src/auth.ts',
                  lineStart: 10,
                  lineEnd: 11,
                  severity: 'high',
                  title: 'Missing JWT expiry check <script>alert(1)</script>',
                  explanation: 'Tokens should always enforce exp.',
                  suggestedFix: 'Pass algorithms and verify exp.',
                  evidenceSnippet: 'const decoded = jwt.decode(token);\nreturn decoded;',
                  verified: true,
                  status: currentStatus,
                  createdAt: '2026-12-18T10:00:30.000Z',
                },
              ],
            },
          }),
        );
      }
      if (url === '/api/findings/f-1' && init?.method === 'PATCH') {
        currentStatus = 'approved';
        return Promise.resolve(
          jsonResponse({
            finding: {
              id: 'f-1',
              runId: 'run-42',
              filePath: 'src/auth.ts',
              lineStart: 10,
              lineEnd: 11,
              severity: 'high',
              title: 'Missing JWT expiry check <script>alert(1)</script>',
              explanation: 'Tokens should always enforce exp.',
              suggestedFix: 'Pass algorithms and verify exp.',
              evidenceSnippet: 'const decoded = jwt.decode(token);\nreturn decoded;',
              verified: true,
              status: 'approved',
              createdAt: '2026-12-18T10:00:30.000Z',
            },
          }),
        );
      }
      if (url === '/api/runs/run-42/post' && init?.method === 'POST') {
        const bodyStr = typeof init.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(bodyStr) as { confirm: boolean };
        postCalls.push(parsed);
        if (!parsed.confirm) {
          return Promise.resolve(
            jsonResponse({
              confirmationRequired: true,
              targetPrUrl: 'https://github.com/octocat/hello-world/pull/42',
              count: 1,
              preview: [
                {
                  findingId: 'f-1',
                  filePath: 'src/auth.ts',
                  lineStart: 10,
                  lineEnd: 11,
                  severity: 'high',
                  title: 'Missing JWT expiry check',
                  commentBody: '[HIGH] Missing JWT expiry check',
                },
              ],
            }),
          );
        }
        currentStatus = 'posted';
        return Promise.resolve(
          jsonResponse({
            confirmationRequired: false,
            postedCount: 1,
            alreadyPosted: false,
            githubReviewUrl: 'https://github.com/octocat/hello-world/pull/42#pullrequestreview-1',
            postedFindingIds: ['f-1'],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <MemoryRouter initialEntries={['/runs/run-42']}>
        <Routes>
          <Route path="/runs/:id" element={<RunDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('waiting for you')).toBeInTheDocument();
    expect(screen.getByText('Fetch PR diff')).toBeInTheDocument();
    expect(screen.getByText(/transient 503 retried/i)).toBeInTheDocument();
    expect(screen.getByText(/found 1 high severity issue/i)).toBeInTheDocument();

    // Evidence block & verified tick rendered cleanly; script tag stays plain text
    expect(screen.getByText(/^verified$/i)).toBeInTheDocument();
    expect(screen.getByText('src/auth.ts')).toBeInTheDocument();
    expect(screen.getByText(/lines 10–11/i)).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();

    // Approve finding
    const approveBtn = screen.getByRole('button', { name: /^approve$/i });
    fireEvent.click(approveBtn);

    const postBtn = await screen.findByRole('button', {
      name: /post approved comments to github/i,
    });
    await waitFor(() => {
      expect(postBtn).toBeEnabled();
    });

    // Clicking Post opens confirmation modal (confirm: false) without posting yet
    fireEvent.click(postBtn);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('[HIGH] Missing JWT expiry check')).toBeInTheDocument();
    expect(postCalls).toEqual([{ confirm: false }]);

    // Clicking Confirm actually posts (confirm: true)
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }));
    await waitFor(() => {
      expect(postCalls).toEqual([{ confirm: false }, { confirm: true }]);
    });
    expect(await screen.findByText(/posted 1 review comment/i)).toBeInTheDocument();
  });

  it('allows saving encrypted GitHub PAT in Settings without exposing it', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/api/auth/me') {
        return Promise.resolve(
          jsonResponse({ user: { id: 'u1', email: 'alice@example.com', emailVerified: true } }),
        );
      }
      if (url === '/api/auth/csrf') {
        return Promise.resolve(jsonResponse({ csrfToken: 'csrf-123' }));
      }
      if (url === '/api/github/token' && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({ credential: { id: 'cred-1', scopes: 'repo' } }, 201));
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AuthProvider>
          <SettingsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    const patInput = await screen.findByLabelText(/github pat/i);
    fireEvent.change(patInput, { target: { value: 'ghp_TestSecretToken123456' } });
    const form = patInput.closest('form');
    expect(form).not.toBeNull();
    if (form) {
      fireEvent.submit(form);
    }

    expect(await screen.findByText(/active token saved \(scopes: repo\)/i)).toBeInTheDocument();
    expect((patInput as HTMLInputElement).value).toBe('');
  });

  it('streams live trace steps over SSE without polling when stream succeeds', async () => {
    const instances: Array<{
      emit: (eventName: string, payload: unknown) => void;
      onopen: (() => void) | null;
      close: ReturnType<typeof vi.fn>;
    }> = [];

    class MockSseEventSource {
      private readonly listeners = new Map<string, Array<(evt: MessageEvent<string>) => void>>();
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        instances.push({
          emit: (eventName: string, payload: unknown) => {
            for (const fn of this.listeners.get(eventName) ?? []) {
              fn(new MessageEvent(eventName, { data: JSON.stringify(payload) }));
            }
          },
          onopen: () => this.onopen?.(),
          close: this.close,
        });
      }

      addEventListener(name: string, fn: (evt: MessageEvent<string>) => void): void {
        const list = this.listeners.get(name) ?? [];
        list.push(fn);
        this.listeners.set(name, list);
      }
    }

    vi.stubGlobal('EventSource', MockSseEventSource);

    let completed = false;
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === '/api/runs/run-sse') {
        return Promise.resolve(
          jsonResponse({
            run: {
              id: 'run-sse',
              sourceType: 'upload',
              sourceRef: 'upload:1-files',
              status: completed ? 'completed' : 'running',
              createdAt: '2026-12-18T10:00:00.000Z',
              updatedAt: '2026-12-18T10:01:00.000Z',
              runSteps: completed
                ? [
                    { seq: 1, kind: 'plan', payload: { args: { steps: ['Step 1 SSE'] } } },
                    { seq: 2, kind: 'final', payload: { summary: 'SSE finished cleanly' } },
                  ]
                : [],
              findings: [],
            },
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/runs/run-sse']}>
        <AuthProvider>
          <Routes>
            <Route path="/runs/:id" element={<RunDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(instances).toHaveLength(1);
    });

    const sse = instances[0];
    sse?.onopen?.();
    sse?.emit('plan', { seq: 1, kind: 'plan', payload: { args: { steps: ['Step 1 SSE'] } } });
    expect(await screen.findByText('Step 1 SSE')).toBeInTheDocument();

    completed = true;
    sse?.emit('final', { seq: 2, kind: 'final', payload: { summary: 'SSE finished cleanly' } });
    sse?.emit('done', { status: 'completed' });

    expect(await screen.findByText('SSE finished cleanly')).toBeInTheDocument();
    expect(requestedUrls.some((u) => u.includes('/steps?after='))).toBe(false);
  });

  it('automatically falls back to 1.5s /steps polling when SSE drops', async () => {
    class FailingEventSource {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        queueMicrotask(() => {
          this.onerror?.();
        });
      }

      addEventListener(): void {}
    }

    vi.stubGlobal('EventSource', FailingEventSource);

    let pollCount = 0;
    let runCompleted = false;
    const stepQueries: string[] = [];

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/api/runs/run-poll') {
        return Promise.resolve(
          jsonResponse({
            run: {
              id: 'run-poll',
              sourceType: 'upload',
              sourceRef: 'upload:1-files',
              status: runCompleted ? 'completed' : 'running',
              createdAt: '2026-12-18T10:00:00.000Z',
              updatedAt: '2026-12-18T10:01:00.000Z',
              runSteps: runCompleted
                ? [
                    { seq: 1, kind: 'plan', payload: { args: { steps: ['Initial plan step'] } } },
                    {
                      seq: 2,
                      kind: 'observation',
                      payload: {
                        tool: 'read_file',
                        response: { path: 'app.ts', startLine: 1, endLine: 5 },
                      },
                    },
                    {
                      seq: 3,
                      kind: 'final',
                      payload: { summary: 'Completed via polling fallback' },
                    },
                  ]
                : [{ seq: 1, kind: 'plan', payload: { args: { steps: ['Initial plan step'] } } }],
              findings: [],
            },
          }),
        );
      }
      if (url.startsWith('/api/runs/run-poll/steps?after=')) {
        stepQueries.push(url);
        pollCount += 1;
        if (pollCount === 1) {
          return Promise.resolve(
            jsonResponse({
              status: 'running',
              steps: [
                {
                  seq: 2,
                  kind: 'observation',
                  payload: {
                    tool: 'read_file',
                    response: { path: 'app.ts', startLine: 1, endLine: 5 },
                  },
                },
              ],
            }),
          );
        }
        runCompleted = true;
        return Promise.resolve(
          jsonResponse({
            status: 'completed',
            steps: [
              { seq: 3, kind: 'final', payload: { summary: 'Completed via polling fallback' } },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/runs/run-poll']}>
        <AuthProvider>
          <Routes>
            <Route path="/runs/:id" element={<RunDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Initial plan step')).toBeInTheDocument();
    expect(await screen.findByText(/polling every 1\.5s/i)).toBeInTheDocument();
    expect(await screen.findByText(/Read app\.ts \(lines 1-5\)/i)).toBeInTheDocument();

    await waitFor(
      () => {
        expect(stepQueries).toEqual([
          '/api/runs/run-poll/steps?after=1',
          '/api/runs/run-poll/steps?after=2',
        ]);
      },
      { timeout: 4000 },
    );
    expect(
      await screen.findByText('Completed via polling fallback', undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
  });
});
