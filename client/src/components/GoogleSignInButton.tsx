import { useState, type MouseEvent } from 'react';
import { apiUrl } from '../api/url';

interface GoogleSignInButtonProps {
  onError?: (message: string) => void;
}

const HEALTH_POLL_INTERVAL_MS = 2000;
const HEALTH_MAX_WAIT_MS = 60000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForBackendReady(): Promise<boolean> {
  const deadline = Date.now() + HEALTH_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(apiUrl('/api/health'), {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        return true;
      }
    } catch {
      // Backend may still be waking up on Render free tier; retry until deadline.
    }
    if (Date.now() + HEALTH_POLL_INTERVAL_MS >= deadline) {
      break;
    }
    await sleep(HEALTH_POLL_INTERVAL_MS);
  }
  return false;
}

export function GoogleSignInButton({ onError }: GoogleSignInButtonProps) {
  const [connecting, setConnecting] = useState(false);
  const googleAuthUrl = apiUrl('/api/auth/google');

  async function handleClick(e: MouseEvent<HTMLAnchorElement>): Promise<void> {
    e.preventDefault();
    if (connecting) {
      return;
    }
    onError?.('');
    setConnecting(true);

    const ready = await waitForBackendReady();
    if (!ready) {
      setConnecting(false);
      onError?.('Server is still waking up. Please wait a few seconds and try again.');
      return;
    }

    window.location.assign(googleAuthUrl);
  }

  return (
    <a
      href={googleAuthUrl}
      aria-busy={connecting}
      onClick={(e) => {
        void handleClick(e);
      }}
      className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-sm hover:bg-slate-50 aria-busy:cursor-wait aria-busy:opacity-70"
    >
      <span aria-hidden="true" className="font-bold text-indigo-600">
        G
      </span>
      {connecting ? 'Waking up server & connecting to Google...' : 'Sign in with Google'}
    </a>
  );
}
