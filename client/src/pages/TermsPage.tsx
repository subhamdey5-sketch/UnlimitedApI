import { Link } from 'react-router-dom';

export function TermsPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
        Draft for a hackathon project, review with a lawyer before real production use.
      </div>

      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Terms of Service</h1>
        <p className="mt-1 text-sm text-slate-600">Last updated: December 18, 2026</p>
      </header>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">1. What this service does</h2>
        <p>
          PR Review Copilot is a student hackathon developer tool that analyzes GitHub Pull Requests
          or uploaded code files using Google Gemini and displays review findings with file and line
          evidence. Nothing is ever posted to GitHub unless you explicitly approve it.
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">2. Your responsibilities</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>You must be at least 18 years old to use this service.</li>
          <li>Only submit code or GitHub PRs you are authorized to review.</li>
          <li>Review AI-generated findings carefully before posting them to GitHub.</li>
          <li>
            Do not attempt brute-force attacks, unauthorized access, or prompt-injection abuse.
          </li>
        </ul>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">3. No warranty</h2>
        <p>
          Because this is a hackathon prototype, the service is provided &ldquo;as is&rdquo; without
          warranties of uptime, accuracy, or fitness for a particular purpose. AI suggestions may
          miss bugs or produce false positives.
        </p>
      </section>

      <section className="space-y-2 text-sm text-slate-700">
        <h2 className="text-lg font-semibold text-slate-900">4. Privacy &amp; account deletion</h2>
        <p>
          Our handling of personal data is explained in the{' '}
          <Link to="/privacy" className="text-indigo-700 underline">
            Privacy Policy
          </Link>
          . You may export your data or delete your account at any time in Settings.
        </p>
      </section>
    </article>
  );
}
