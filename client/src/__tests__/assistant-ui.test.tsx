import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { TinyAssistantWidget } from '../components/TinyAssistantWidget';
import { AuthProvider } from '../context/AuthContext';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="current-path">{location.pathname}</div>;
}

describe('TinyAssistantWidget', () => {
  it('opens, calls /api/assistant/chat for authenticated users, and navigates on suggestion click', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: { id: 'u1', email: 'dev@example.com', emailVerified: true },
              csrfToken: 'csrf-token-1',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/assistant/chat')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              reply: 'Head over to AI CTO Chat to plan your 7 workstreams.',
              navigations: [{ label: 'Open AI CTO Chat', path: '/cto' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthProvider>
          <Routes>
            <Route path="*" element={<LocationProbe />} />
          </Routes>
          <TinyAssistantWidget />
        </AuthProvider>
      </MemoryRouter>,
    );

    const toggle = await screen.findByRole('button', { name: /open assistant chat/i });
    fireEvent.click(toggle);

    const input = screen.getByLabelText(/assistant message/i);
    fireEvent.change(input, { target: { value: 'Where is the CTO planner?' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/head over to ai cto chat to plan your 7 workstreams/i),
      ).toBeInTheDocument();
    });

    const navBtn = screen.getByRole('button', { name: /open ai cto chat/i });
    fireEvent.click(navBtn);

    expect(screen.getByTestId('current-path')).toHaveTextContent('/cto');
    vi.unstubAllGlobals();
  });
});
