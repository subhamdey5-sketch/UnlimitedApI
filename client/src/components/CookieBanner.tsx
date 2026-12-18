import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api/client';

const COOKIE_ACK_STORAGE_KEY = 'pr_cookie_notice_ack';

export function CookieBanner() {
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(COOKIE_ACK_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [submitting, setSubmitting] = useState(false);

  if (dismissed) {
    return null;
  }

  async function handleAcknowledge(): Promise<void> {
    setSubmitting(true);
    try {
      await apiRequest('/api/account/cookies/acknowledge', { method: 'POST' });
    } catch {
      // Still dismiss UI notice locally if request fails offline; consent is essential-only.
    } finally {
      try {
        window.localStorage.setItem(COOKIE_ACK_STORAGE_KEY, '1');
      } catch {
        // Ignore storage errors
      }
      setSubmitting(false);
      setDismissed(true);
    }
  }

  return (
    <aside
      role="region"
      aria-label="Cookie notice"
      className="fixed bottom-4 left-4 right-4 z-50 mx-auto max-w-3xl rounded-xl border border-slate-300 bg-white p-4 shadow-lg"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-slate-700">
          We only use <strong>essential</strong> cookies for your login session and CSRF protection.
          No analytics, no ads, and no tracking cookies. Read our{' '}
          <Link
            to="/cookies"
            className="font-medium text-indigo-700 underline hover:text-indigo-900"
          >
            Cookie Policy
          </Link>
          .
        </p>
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleAcknowledge()}
          className="shrink-0 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? 'Saving...' : 'Got it'}
        </button>
      </div>
    </aside>
  );
}
