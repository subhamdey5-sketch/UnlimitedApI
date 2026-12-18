import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { CookieBanner } from '../components/CookieBanner';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { AuthProvider } from '../context/AuthContext';
import { LoginPage } from '../pages/LoginPage';
import { PrivacyPage } from '../pages/PrivacyPage';
import { SignupPage } from '../pages/SignupPage';

describe('Auth, Cookie Banner, and Legal UI', () => {
  it('keeps signup submit disabled until both unchecked consent boxes are ticked', () => {
    render(
      <MemoryRouter>
        <SignupPage />
      </MemoryRouter>,
    );

    const emailInput = screen.getByLabelText(/email address/i);
    const passwordInput = screen.getByLabelText(/^password$/i);
    const termsBox = screen.getByRole('checkbox', { name: /i agree to the terms/i });
    const privacyBox = screen.getByRole('checkbox', { name: /i have read the privacy policy/i });
    const submitBtn = screen.getByRole('button', { name: /create account/i });

    expect(termsBox).not.toBeChecked();
    expect(privacyBox).not.toBeChecked();
    expect(submitBtn).toBeDisabled();
    expect(screen.getByText(/why we collect your data/i)).toBeInTheDocument();

    fireEvent.change(emailInput, { target: { value: 'dev@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'StrongPassphrase!2026' } });
    expect(submitBtn).toBeDisabled();

    fireEvent.click(termsBox);
    expect(submitBtn).toBeDisabled();

    fireEvent.click(privacyBox);
    expect(submitBtn).toBeEnabled();
    expect(screen.getByRole('link', { name: /sign in with google/i })).toHaveAttribute(
      'href',
      '/api/auth/google',
    );
  });

  it('renders Sign in with Google link on LoginPage', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve(JSON.stringify({ error: 'Unauthorized' })),
      }),
    );

    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /sign in with google/i })).toHaveAttribute(
      'href',
      '/api/auth/google',
    );

    vi.unstubAllGlobals();
  });

  it('displays essential-only cookie banner with Got it button and /cookies link', () => {
    window.localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        text: () => Promise.resolve(JSON.stringify({ csrfToken: 't', acknowledged: true })),
      }),
    );

    render(
      <MemoryRouter>
        <CookieBanner />
      </MemoryRouter>,
    );

    expect(screen.getByText(/only use/i)).toHaveTextContent(/essential/i);
    expect(screen.getByRole('link', { name: /cookie policy/i })).toHaveAttribute(
      'href',
      '/cookies',
    );
    expect(screen.getByRole('button', { name: /got it/i })).toBeInTheDocument();

    vi.unstubAllGlobals();
  });

  it('renders hackathon privacy notice with Gemini API, 30-day retention, DPDP Act 2023 & GDPR', () => {
    render(
      <MemoryRouter>
        <PrivacyPage />
      </MemoryRouter>,
    );

    expect(
      screen.getByText(
        /draft for a hackathon project, review with a lawyer before real production use/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/google gemini api/i)).toBeInTheDocument();
    expect(screen.getByText(/dpdp\)? act 2023/i)).toBeInTheDocument();
    expect(screen.getAllByText(/30 days/i).length).toBeGreaterThan(0);
  });

  it('waits for backend JSON /api/health before redirecting to Google Sign-In', async () => {
    const assignMock = vi.fn();
    vi.stubGlobal('location', { assign: assignMock });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'content-type': 'text/html' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    render(<GoogleSignInButton />);
    const link = screen.getByRole('link', { name: /sign in with google/i });
    fireEvent.click(link);

    await waitFor(
      () => {
        expect(assignMock).toHaveBeenCalledWith('/api/auth/google');
      },
      { timeout: 5000 },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({ method: 'GET' }),
    );

    vi.unstubAllGlobals();
  });
});
