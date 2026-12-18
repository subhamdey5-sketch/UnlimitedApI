import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCachedCsrfToken } from '../api/client';
import { AuthProvider } from '../context/AuthContext';
import { CtoPage } from '../pages/CtoPage';
import type { CtoWorkstreamDto } from '../types/cto';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeWorkstreams(): CtoWorkstreamDto[] {
  const categories = [
    'frontend',
    'backend',
    'database',
    'api_keys',
    'testing',
    'deployment_versioning',
    'bugs',
  ] as const;

  return categories.map((category, idx) => ({
    id: `ws-${String(idx + 1)}`,
    sessionId: 'cto-1',
    category,
    title: `${category} team plan`,
    summary: `Scope for ${category} workstream.`,
    tasks: [
      {
        title: `Build ${category} task`,
        detail: `Implement ${category} deliverables.`,
        priority: 'p0',
        acceptanceCriteria: `${category} verified in CI.`,
      },
    ],
    dependencies: ['Core auth'],
    risks: [`${category} edge case`],
    status: category === 'frontend' ? 'done' : 'pending',
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:01:00.000Z',
  }));
}

describe('AI CTO Chat & Team Workstream UI', () => {
  beforeEach(() => {
    clearCachedCsrfToken();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates an AI CTO session from the chat composer and renders 7 sections + progress pie chart', async () => {
    let workstreams = makeWorkstreams();
    let messages = [
      {
        id: 'm1',
        sessionId: 'cto-1',
        seq: 1,
        role: 'user',
        content: 'Build an invoicing platform with strict security.',
        payload: null,
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 'm2',
        sessionId: 'cto-1',
        seq: 2,
        role: 'cto',
        content: 'Divided your invoicing platform across all 7 engineering teams.',
        payload: null,
        createdAt: '2026-12-18T10:00:05.000Z',
        updatedAt: '2026-12-18T10:00:05.000Z',
      },
    ];

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url === '/api/auth/me') {
        return Promise.resolve(
          jsonResponse({ user: { id: 'u1', email: 'alice@example.com', emailVerified: true } }),
        );
      }
      if (url === '/api/auth/csrf') {
        return Promise.resolve(jsonResponse({ csrfToken: 'csrf-cto' }));
      }
      if (url.startsWith('/api/cto/sessions?')) {
        return Promise.resolve(jsonResponse({ sessions: [], nextCursor: null }));
      }
      if (url === '/api/cto/sessions' && init?.method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            {
              session: {
                id: 'cto-1',
                userId: 'u1',
                title: 'Invoicing Platform Plan',
                goalPrompt: 'Build an invoicing platform with strict security.',
                sourceType: 'none',
                sourceRef: '',
                status: 'completed',
                createdAt: '2026-12-18T10:00:00.000Z',
                updatedAt: '2026-12-18T10:00:05.000Z',
                messages,
                workstreams,
              },
            },
            201,
          ),
        );
      }
      if (url === '/api/cto/sessions/cto-1' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(
          jsonResponse({
            session: {
              id: 'cto-1',
              userId: 'u1',
              title: 'Invoicing Platform Plan',
              goalPrompt: 'Build an invoicing platform with strict security.',
              sourceType: 'none',
              sourceRef: '',
              status: 'completed',
              createdAt: '2026-12-18T10:00:00.000Z',
              updatedAt: '2026-12-18T10:00:05.000Z',
              messages,
              workstreams,
            },
          }),
        );
      }
      if (url.startsWith('/api/cto/workstreams/') && init?.method === 'PATCH') {
        const wsId = url.split('/').pop() ?? '';
        const bodyText = typeof init.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(bodyText) as {
          status: CtoWorkstreamDto['status'];
        };
        workstreams = workstreams.map((w) => (w.id === wsId ? { ...w, status: parsed.status } : w));
        const updated = workstreams.find((w) => w.id === wsId);
        return Promise.resolve(jsonResponse({ workstream: updated }));
      }
      if (url === '/api/cto/sessions/cto-1/messages' && init?.method === 'POST') {
        const bodyText = typeof init.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(bodyText) as { prompt: string };
        const userMessage = {
          id: 'm3',
          sessionId: 'cto-1',
          seq: 3,
          role: 'user',
          content: parsed.prompt,
          payload: null,
          createdAt: '2026-12-18T10:01:00.000Z',
          updatedAt: '2026-12-18T10:01:00.000Z',
        };
        messages = [...messages, userMessage];
        return Promise.resolve(jsonResponse({ status: 'queued', userMessage }, 202));
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/cto']}>
        <AuthProvider>
          <Routes>
            <Route path="/cto" element={<CtoPage />} />
            <Route path="/cto/:id" element={<CtoPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    const promptBox = await screen.findByLabelText(/ai cto chat box/i);
    fireEvent.change(promptBox, {
      target: { value: 'Build an invoicing platform with strict security.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /ask ai cto & divide work/i }));

    // Navigates to /cto/cto-1 and shows all 7 sections + pie chart
    expect(
      await screen.findByText(/team workstreams \(7 \/ 7 sections ready\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText('1 / 7 sections completed')).toBeInTheDocument();
    expect(screen.getByText('14%')).toBeInTheDocument();
    expect(screen.getByText('frontend team plan')).toBeInTheDocument();
    expect(screen.getByText('api_keys team plan')).toBeInTheDocument();
    expect(screen.getByText('deployment_versioning team plan')).toBeInTheDocument();
    expect(screen.getByText('bugs team plan')).toBeInTheDocument();

    // Mark a second section done and verify pie chart updates from 14% -> 29%
    const markDoneButtons = screen.getAllByRole('button', { name: /mark done/i });
    const secondMarkDone = markDoneButtons[1];
    expect(secondMarkDone).toBeDefined();
    if (secondMarkDone) {
      fireEvent.click(secondMarkDone);
    }

    await waitFor(() => {
      expect(screen.getByText('2 / 7 sections completed')).toBeInTheDocument();
      expect(screen.getByText('29%')).toBeInTheDocument();
    });

    // Send a follow-up chat message
    const followUpInput = screen.getByLabelText(/follow up with ai cto/i);
    fireEvent.change(followUpInput, {
      target: { value: 'Add Stripe webhook retries to backend.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(await screen.findByText('Add Stripe webhook retries to backend.')).toBeInTheDocument();
  });
});
