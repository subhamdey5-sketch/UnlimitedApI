import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../api/client';

export function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [status, setStatus] = useState<'idle' | 'verifying' | 'success' | 'error'>(
    token ? 'verifying' : 'error',
  );
  const [message, setMessage] = useState(
    token ? 'Verifying your email...' : 'Missing verification token.',
  );

  useEffect(() => {
    if (!token) {
      return;
    }
    let cancelled = false;
    void apiRequest<{ message: string }>('/api/auth/verify-email', {
      method: 'POST',
      body: { token },
    })
      .then((res) => {
        if (!cancelled) {
          setStatus('success');
          setMessage(res.message);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setStatus('error');
          setMessage(err instanceof Error ? err.message : 'Verification failed.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-xl font-semibold text-slate-900">Email verification</h1>
      <p
        role={status === 'error' ? 'alert' : 'status'}
        className={`mt-4 rounded-lg px-3 py-2 text-sm ${
          status === 'success'
            ? 'bg-emerald-50 text-emerald-800'
            : status === 'error'
              ? 'bg-red-50 text-red-700'
              : 'bg-slate-50 text-slate-700'
        }`}
      >
        {message}
      </p>
      <p className="mt-4 text-sm">
        <Link to="/login" className="font-medium text-indigo-700 underline">
          Go to log in
        </Link>
      </p>
    </div>
  );
}
