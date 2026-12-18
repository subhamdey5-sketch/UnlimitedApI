import { Link } from 'react-router-dom';

export function PrivacyPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
        Draft for a hackathon project, review with a lawyer before real production use.
      </div>

      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Privacy Policy</h1>
        <p className="mt-1 text-sm text-slate-600">Last updated: December 18, 2026</p>
      </header>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">1. What we collect</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Email address</li>
          <li>Hashed password (hashed with bcrypt cost 12; we never store plaintext passwords)</li>
          <li>GitHub Personal Access Token (optional, only if you add one, stored encrypted)</li>
          <li>The code files or GitHub Pull Request diffs you submit for review</li>
          <li>AI agent trace steps and code review findings generated for your runs</li>
          <li>Consent records (consent type, policy version, timestamp, hashed IP, user agent)</li>
          <li>Security and audit logs (login events, lockouts, token rotation, data export)</li>
        </ul>
      </section>

      <section className="space-y-3 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">2. Why we collect each item</h2>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-slate-200 text-left text-xs sm:text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="border border-slate-200 p-2 font-semibold">Data</th>
                <th className="border border-slate-200 p-2 font-semibold">Purpose</th>
                <th className="border border-slate-200 p-2 font-semibold">Legal basis</th>
                <th className="border border-slate-200 p-2 font-semibold">How long we keep it</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-slate-200 p-2">Email &amp; hashed password</td>
                <td className="border border-slate-200 p-2">
                  Account creation, login, password reset
                </td>
                <td className="border border-slate-200 p-2">Contract / requested service</td>
                <td className="border border-slate-200 p-2">Until you delete your account</td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2">GitHub token (optional)</td>
                <td className="border border-slate-200 p-2">
                  Read private PRs and post findings you explicitly approve
                </td>
                <td className="border border-slate-200 p-2">Explicit user consent</td>
                <td className="border border-slate-200 p-2">
                  Until you remove it or delete account
                </td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2">Submitted code &amp; review results</td>
                <td className="border border-slate-200 p-2">Generate AI code review findings</td>
                <td className="border border-slate-200 p-2">
                  Explicit consent &amp; service delivery
                </td>
                <td className="border border-slate-200 p-2">Auto-deleted after 30 days</td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2">Consent records</td>
                <td className="border border-slate-200 p-2">
                  Demonstrate compliance &amp; consent proof
                </td>
                <td className="border border-slate-200 p-2">Legal compliance</td>
                <td className="border border-slate-200 p-2">Life of account plus a short period</td>
              </tr>
              <tr>
                <td className="border border-slate-200 p-2">Security &amp; audit logs</td>
                <td className="border border-slate-200 p-2">
                  Prevent brute-force attacks and token reuse
                </td>
                <td className="border border-slate-200 p-2">Legitimate security interest</td>
                <td className="border border-slate-200 p-2">
                  90 days (no personal data in payload)
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">3. Who sees your data</h2>
        <p>
          Only you can view your account, runs, and findings. Submitted code and PR diffs are sent
          to the <strong>Google Gemini API</strong> solely to produce your code review. We never
          sell your data, never run third-party ads, and never share your code with other users.
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">4. Where it is stored</h2>
        <p>
          The frontend is hosted on <strong>Vercel</strong>, the backend API runs on{' '}
          <strong>Render</strong>, and the database is stored on <strong>Supabase</strong>{' '}
          (PostgreSQL).
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">5. How long we keep it</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Account data: kept until you delete your account.</li>
          <li>Submitted code and review runs: automatically deleted after 30 days.</li>
          <li>Security logs: kept for 90 days.</li>
          <li>Consent records: kept as proof for the life of the account plus a short period.</li>
        </ul>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">6. Your rights</h2>
        <p>
          You have the right to access, export (JSON download in{' '}
          <Link to="/settings" className="underline">
            Settings
          </Link>
          ), correct, or permanently delete your data, and to withdraw consent at any time. To
          exercise any right, contact{' '}
          <a href="mailto:privacy@example.com" className="text-indigo-700 underline">
            privacy@example.com
          </a>
          .
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">7. Security measures</h2>
        <p>
          We protect your account with bcrypt (cost 12) password hashing, short-lived JWT access
          tokens and rotating refresh tokens in HttpOnly, Secure, SameSite=Strict cookies, CSRF
          protection, AES-256-GCM encryption for stored GitHub tokens, strict CORS, rate limiting,
          account lockouts, and HTTPS/TLS encryption in transit.
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">8. Children</h2>
        <p>This service is not intended for anyone under the age of 18.</p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">9. Changes to this policy</h2>
        <p>
          If we materially update this policy, we will update the version date above and ask for
          fresh consent where required.
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">10. Grievance contact</h2>
        <p>
          In line with India&apos;s Digital Personal Data Protection (DPDP) Act 2023 and GDPR
          principles, you may reach our Grievance Officer / privacy contact at{' '}
          <a href="mailto:privacy@example.com" className="text-indigo-700 underline">
            privacy@example.com
          </a>
          .
        </p>
      </section>
    </article>
  );
}
