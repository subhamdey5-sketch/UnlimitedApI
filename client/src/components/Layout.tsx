import { Link, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '../context/AuthContext';
import { CookieBanner } from './CookieBanner';
import { TinyAssistantWidget } from './TinyAssistantWidget';

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout(): Promise<void> {
    await logout();
    void navigate('/login');
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-indigo-700 focus:shadow"
      >
        Skip to content
      </a>

      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <Link
            to={user ? '/dashboard' : '/login'}
            className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-900"
          >
            <img src="/logo.png" alt="" className="h-8 w-8 rounded-full object-cover" />
            <span>Webplanner</span>
          </Link>
          <nav aria-label="Main navigation" className="flex flex-wrap items-center gap-3 text-base">
            {user ? (
              <>
                <Link
                  to="/dashboard"
                  className="rounded-md px-2 py-1 text-slate-700 hover:text-indigo-700"
                >
                  Dashboard
                </Link>
                <Link
                  to="/cto"
                  className="rounded-md px-2 py-1 font-medium text-indigo-700 hover:text-indigo-900"
                >
                  AI CTO Chat
                </Link>
                <Link
                  to="/settings"
                  className="rounded-md px-2 py-1 text-slate-700 hover:text-indigo-700"
                >
                  Settings
                </Link>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-100"
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <Link
                  to="/login"
                  className="rounded-md px-2 py-1 text-slate-700 hover:text-indigo-700"
                >
                  Log in
                </Link>
                <Link
                  to="/signup"
                  className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  Sign up
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">
        {children}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 text-sm text-slate-600">
          <span>Webplanner (Student Hackathon Project)</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link to="/privacy" className="underline hover:text-slate-900">
              Privacy Policy
            </Link>
            <Link to="/terms" className="underline hover:text-slate-900">
              Terms
            </Link>
            <Link to="/cookies" className="underline hover:text-slate-900">
              Cookies
            </Link>
          </div>
        </div>
      </footer>

      <CookieBanner />
      <TinyAssistantWidget />
    </div>
  );
}
