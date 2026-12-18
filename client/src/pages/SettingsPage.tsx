import { useState, type SyntheticEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiRequest, clearCachedCsrfToken } from '../api/client';
import { PasswordInput } from '../components/PasswordInput';
import { useAuth } from '../context/AuthContext';

export function SettingsPage() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();

  const [githubToken, setGithubToken] = useState('');
  const [showGithubToken, setShowGithubToken] = useState(false);
  const [savedScopes, setSavedScopes] = useState<string | null>(null);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [busyAction, setBusyAction] = useState<'github' | 'export' | 'logoutAll' | 'delete' | null>(
    null,
  );

  async function handleSaveGitHubToken(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    setBusyAction('github');
    try {
      const res = await apiRequest<{ credential: { id: string; scopes: string } }>(
        '/api/github/token',
        {
          method: 'POST',
          body: { token: githubToken.trim() },
        },
      );
      setSavedScopes(res.credential.scopes);
      setGithubToken('');
      setStatusMessage(`GitHub token encrypted and saved (scopes: ${res.credential.scopes}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save GitHub token.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadData(): Promise<void> {
    setError(null);
    setStatusMessage(null);
    setBusyAction('export');
    try {
      const data = await apiRequest<Record<string, unknown>>('/api/account/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'pr-review-copilot-export.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setStatusMessage('Your JSON data export has been downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLogoutAll(): Promise<void> {
    setError(null);
    setStatusMessage(null);
    setBusyAction('logoutAll');
    try {
      await apiRequest('/api/auth/logout-all', { method: 'POST' });
      clearCachedCsrfToken();
      setUser(null);
      void navigate('/login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not log out all sessions');
      setBusyAction(null);
    }
  }

  async function handleDeleteAccount(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    setBusyAction('delete');
    try {
      await apiRequest('/api/account', {
        method: 'DELETE',
        body: { password: deletePassword },
      });
      clearCachedCsrfToken();
      setUser(null);
      void navigate('/signup');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete account');
      setBusyAction(null);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">Account Settings</h1>
        <p className="mt-1 text-base text-slate-600">Signed in as {user?.email}</p>

        {statusMessage ? (
          <p
            role="status"
            className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            {statusMessage}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {error}
          </p>
        ) : null}
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">GitHub Personal Access Token</h2>
        <p className="mt-1 text-sm text-slate-600">
          Used only to read private PRs and post review comments after your explicit confirmation.
          Encrypted at rest with AES-256-GCM and never shown again. Use a fine-grained PAT or a
          classic token with <code className="rounded bg-slate-100 px-1">repo</code> /{' '}
          <code className="rounded bg-slate-100 px-1">public_repo</code> scope.
        </p>

        {savedScopes ? (
          <p className="mt-2 text-sm font-medium text-emerald-800">
            Active token saved (scopes: {savedScopes})
          </p>
        ) : null}

        <form onSubmit={(e) => void handleSaveGitHubToken(e)} className="mt-4 space-y-3">
          <div>
            <label htmlFor="github-pat-input" className="block text-sm font-medium text-slate-800">
              GitHub PAT
            </label>
            <div className="relative mt-1">
              <input
                id="github-pat-input"
                type={showGithubToken ? 'text' : 'password'}
                value={githubToken}
                onChange={(e) => {
                  setGithubToken(e.target.value);
                }}
                autoComplete="off"
                placeholder="ghp_... or github_pat_..."
                className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 pr-16 text-sm text-slate-900 shadow-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
              <button
                type="button"
                onClick={() => {
                  setShowGithubToken((prev) => !prev);
                }}
                aria-label={showGithubToken ? 'Hide token' : 'Show token'}
                aria-pressed={showGithubToken}
                className="absolute inset-y-1 right-1 rounded px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                {showGithubToken ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>
          <button
            type="submit"
            disabled={busyAction !== null || githubToken.trim().length < 10}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {busyAction === 'github' ? 'Saving...' : 'Save encrypted token'}
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Data Rights &amp; Sessions</h2>
        <p className="mt-1 text-sm text-slate-600">
          Download a complete JSON copy of your account data, or revoke all active sessions across
          devices.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleDownloadData()}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {busyAction === 'export' ? 'Preparing export...' : 'Download my data'}
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleLogoutAll()}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {busyAction === 'logoutAll' ? 'Revoking...' : 'Log out everywhere'}
          </button>
        </div>
      </section>

      <section className="rounded-2xl border border-red-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-red-800">Delete my account</h2>
        <p className="mt-1 text-sm text-slate-700">
          Permanently deletes your user profile, consents, encrypted GitHub credentials, review
          runs, findings, and audit logs. This cannot be undone.
        </p>
        <form onSubmit={(e) => void handleDeleteAccount(e)} className="mt-4 space-y-4">
          <PasswordInput
            id="delete-confirm-password"
            label="Confirm your password to delete account"
            value={deletePassword}
            onChange={setDeletePassword}
            autoComplete="current-password"
          />
          <button
            type="submit"
            disabled={busyAction !== null || deletePassword.length === 0}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busyAction === 'delete' ? 'Deleting...' : 'Delete my account'}
          </button>
        </form>
      </section>
    </div>
  );
}
