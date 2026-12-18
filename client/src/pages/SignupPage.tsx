import { useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { apiUrl } from '../api/url';
import { PasswordInput } from '../components/PasswordInput';

export function SignupPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const canSubmit =
    !submitting &&
    email.trim().length > 0 &&
    password.length >= 12 &&
    termsAccepted &&
    privacyAccepted;

  async function handleSubmit(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/signup', {
        method: 'POST',
        body: {
          email,
          password,
          termsAccepted,
          privacyAccepted,
        },
      });
      setSuccessMessage(res.message);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-4xl gap-6 md:grid-cols-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:col-span-3">
        <h1 className="text-xl font-semibold text-slate-900">Create your account</h1>
        <p className="mt-1 text-sm text-slate-600">
          Single-user developer account for AI-assisted PR reviews.
        </p>

        {successMessage ? (
          <div
            role="status"
            className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900"
          >
            <p className="font-medium">Check your email</p>
            <p className="mt-1">{successMessage}</p>
            <p className="mt-3">
              <Link to="/login" className="font-medium text-emerald-800 underline">
                Continue to log in
              </Link>
            </p>
          </div>
        ) : (
          <>
            <div className="mt-5">
              <a
                href={apiUrl('/api/auth/google')}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-sm hover:bg-slate-50"
              >
                <span aria-hidden="true" className="font-bold text-indigo-600">
                  G
                </span>
                Sign in with Google
              </a>
              <div className="my-4 flex items-center gap-3 text-xs uppercase text-slate-400">
                <span className="h-px flex-1 bg-slate-200" />
                <span>or</span>
                <span className="h-px flex-1 bg-slate-200" />
              </div>
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
              <div>
                <label htmlFor="signup-email" className="block text-sm font-medium text-slate-800">
                  Email address
                </label>
                <input
                  id="signup-email"
                  name="email"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                  }}
                  autoComplete="email"
                  required
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                />
              </div>

              <PasswordInput
                id="signup-password"
                label="Password"
                value={password}
                onChange={setPassword}
                autoComplete="new-password"
                showStrengthHint
              />

              <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={termsAccepted}
                    onChange={(e) => {
                      setTermsAccepted(e.target.checked);
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span className="text-slate-800">
                    I agree to the{' '}
                    <Link to="/terms" className="font-medium text-indigo-700 underline">
                      Terms
                    </Link>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={privacyAccepted}
                    onChange={(e) => {
                      setPrivacyAccepted(e.target.checked);
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span className="text-slate-800">
                    I have read the{' '}
                    <Link to="/privacy" className="font-medium text-indigo-700 underline">
                      Privacy Policy
                    </Link>
                  </span>
                </label>
              </div>

              {error ? (
                <p
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
                >
                  {error}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={!canSubmit}
                className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? 'Creating account...' : 'Create account'}
              </button>
            </form>
          </>
        )}

        <p className="mt-4 text-xs text-slate-600">
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-indigo-700 underline">
            Log in
          </Link>
        </p>
      </section>

      <aside
        aria-label="Why we collect your data"
        className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:col-span-2"
      >
        <h2 className="text-base font-semibold text-slate-900">Why we collect your data</h2>
        <ul className="mt-3 space-y-2.5 text-sm text-slate-700">
          <li>
            <strong>Email &amp; hashed password:</strong> To authenticate your account securely (we
            use bcrypt cost 12 and never store plaintext passwords).
          </li>
          <li>
            <strong>Consent &amp; essential cookies:</strong> To record proof of your agreement and
            keep your login session + CSRF protection working. No ads or tracking.
          </li>
          <li>
            <strong>Submitted code &amp; PRs:</strong> Sent to the Google Gemini API solely to
            generate your code review findings and auto-deleted after 30 days.
          </li>
          <li>
            <strong>Your control:</strong> You can export all your data as JSON or permanently
            delete your account anytime in Settings.
          </li>
        </ul>
        <p className="mt-4 text-xs text-slate-600">
          Read full details in our{' '}
          <Link to="/privacy" className="underline">
            Privacy Policy
          </Link>
          ,{' '}
          <Link to="/terms" className="underline">
            Terms
          </Link>
          , and{' '}
          <Link to="/cookies" className="underline">
            Cookie Policy
          </Link>
          .
        </p>
      </aside>
    </div>
  );
}
