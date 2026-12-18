import { useId, useState } from 'react';

interface PasswordInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  showStrengthHint?: boolean;
  required?: boolean;
}

function evaluateStrength(password: string): { label: string; colorClass: string; ok: boolean } {
  const byteLength = new TextEncoder().encode(password).length;
  if (password.length === 0) {
    return {
      label: 'Use 12 to 72 bytes. Avoid common passwords or repeated characters.',
      colorClass: 'text-slate-500',
      ok: false,
    };
  }
  if (password.length < 12) {
    return {
      label: `Too short (${String(password.length)}/12 characters minimum).`,
      colorClass: 'text-amber-700',
      ok: false,
    };
  }
  if (byteLength > 72) {
    return {
      label: `Too long (${String(byteLength)}/72 bytes maximum for bcrypt).`,
      colorClass: 'text-red-700',
      ok: false,
    };
  }
  const classes = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^a-zA-Z0-9]/.test(password),
  ].filter(Boolean).length;

  if (password.length >= 16 && classes >= 3) {
    return { label: 'Strong passphrase', colorClass: 'text-emerald-700', ok: true };
  }
  if (classes >= 2) {
    return {
      label: 'Good length (meets 12-char minimum)',
      colorClass: 'text-indigo-700',
      ok: true,
    };
  }
  return {
    label: 'Meets 12-char minimum; adding mixed characters makes it stronger.',
    colorClass: 'text-slate-700',
    ok: true,
  };
}

export function PasswordInput({
  id,
  label,
  value,
  onChange,
  autoComplete,
  showStrengthHint = false,
  required = true,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const hintId = useId();
  const strength = showStrengthHint ? evaluateStrength(value) : null;

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          name={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          autoComplete={autoComplete}
          required={required}
          aria-describedby={strength ? hintId : undefined}
          className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 pr-16 text-sm text-slate-900 shadow-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
        />
        <button
          type="button"
          onClick={() => {
            setVisible((prev) => !prev);
          }}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="absolute inset-y-1 right-1 rounded px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
      {strength ? (
        <p id={hintId} className={`mt-1 text-xs ${strength.colorClass}`}>
          {strength.label}
        </p>
      ) : null}
    </div>
  );
}
