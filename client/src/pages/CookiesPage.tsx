import { Link } from 'react-router-dom';

export function CookiesPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
        Draft for a hackathon project, review with a lawyer before real production use.
      </div>

      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Cookie Policy</h1>
        <p className="mt-1 text-sm text-slate-600">Last updated: December 18, 2026</p>
      </header>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">1. Essential cookies only</h2>
        <p>
          We only use <strong>strictly essential cookies</strong> required for authentication and
          security. We do <strong>not</strong> use analytics, advertising, or cross-site tracking
          cookies.
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">2. Cookies we set</h2>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-slate-200 text-left text-xs sm:text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="border border-slate-200 p-2 font-semibold">Cookie</th>
                <th className="border border-slate-200 p-2 font-semibold">Purpose</th>
                <th className="border border-slate-200 p-2 font-semibold">Duration</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-slate-200 p-2 font-mono">pr_access</td>
                <td className="border border-slate-200 p-2">
                  HttpOnly, Secure, SameSite=Strict access JWT for authenticated API requests
                </td>
                <td className="border border-slate-200 p-2">15 minutes</td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2 font-mono">pr_refresh</td>
                <td className="border border-slate-200 p-2">
                  HttpOnly, Secure, SameSite=Strict rotating refresh token scoped to /api/auth
                </td>
                <td className="border border-slate-200 p-2">7 days</td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2 font-mono">pr_csrf</td>
                <td className="border border-slate-200 p-2">
                  Double-submit CSRF protection token for state-changing requests
                </td>
                <td className="border border-slate-200 p-2">24 hours</td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2 font-mono">pr_cookie_ack</td>
                <td className="border border-slate-200 p-2">
                  Records that you dismissed the essential cookie notice
                </td>
                <td className="border border-slate-200 p-2">180 days</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">3. Future non-essential cookies</h2>
        <p>
          If any non-essential cookie is ever introduced in the future, it will be strictly opt-in
          (off by default) with equally prominent Accept and Reject buttons before any non-essential
          cookie is set.
        </p>
      </section>

      <p className="text-sm">
        See also our{' '}
        <Link to="/privacy" className="text-indigo-700 underline">
          Privacy Policy
        </Link>{' '}
        and{' '}
        <Link to="/terms" className="text-indigo-700 underline">
          Terms of Service
        </Link>
        .
      </p>
    </article>
  );
}
