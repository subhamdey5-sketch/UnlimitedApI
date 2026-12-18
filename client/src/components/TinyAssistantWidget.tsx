import { useState, type SyntheticEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface NavigationSuggestion {
  label: string;
  path: string;
  reason?: string;
}

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  navigations?: NavigationSuggestion[];
}

interface AssistantChatResponse {
  reply: string;
  navigations: NavigationSuggestion[];
}

const AUTHENTICATED_SHORTCUTS: NavigationSuggestion[] = [
  { label: 'Dashboard', path: '/dashboard' },
  { label: 'AI CTO Chat', path: '/cto' },
  { label: 'Settings', path: '/settings' },
];

const PUBLIC_SHORTCUTS: NavigationSuggestion[] = [
  { label: 'Log in', path: '/login' },
  { label: 'Sign up', path: '/signup' },
  { label: 'Privacy', path: '/privacy' },
  { label: 'Terms', path: '/terms' },
];

export function TinyAssistantWidget() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: 'Hi! Ask me anything or tell me where you want to go in Webplanner.',
    },
  ]);

  const shortcuts = user ? AUTHENTICATED_SHORTCUTS : PUBLIC_SHORTCUTS;

  function goTo(path: string): void {
    void navigate(path);
    setOpen(false);
  }

  async function handleSend(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) {
      return;
    }

    setError(null);
    const userMsg: ChatItem = {
      id: `u-${String(Date.now())}`,
      role: 'user',
      content: trimmed,
    };

    if (!user) {
      setMessages((prev) => [
        ...prev,
        userMsg,
        {
          id: `a-${String(Date.now())}`,
          role: 'assistant',
          content: 'Please log in to chat with Webplanner Bot. You can use the quick links below:',
          navigations: PUBLIC_SHORTCUTS,
        },
      ]);
      setInput('');
      return;
    }

    const history = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const res = await apiRequest<AssistantChatResponse>('/api/assistant/chat', {
        method: 'POST',
        body: {
          message: trimmed,
          currentPath: location.pathname,
          history,
        },
      });
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${String(Date.now())}`,
          role: 'assistant',
          content: res.reply,
          navigations: res.navigations,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach assistant');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2">
      {open ? (
        <section
          aria-label="Webplanner Assistant"
          className="flex w-80 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:w-96"
        >
          <header className="flex items-center justify-between border-b border-slate-200 bg-indigo-600 px-3.5 py-2.5 text-white">
            <div className="flex items-center gap-2">
              <img src="/logo.png" alt="" className="h-6 w-6 rounded-full bg-white object-cover" />
              <span className="text-sm font-semibold">Webplanner Bot</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
              }}
              aria-label="Close assistant"
              className="rounded-md px-1.5 py-0.5 text-xs font-medium text-indigo-100 hover:bg-indigo-500 hover:text-white"
            >
              Close
            </button>
          </header>

          <div className="flex flex-wrap gap-1.5 border-b border-slate-100 bg-slate-50 px-3 py-2">
            {shortcuts.map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => {
                  goTo(item.path);
                }}
                className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex max-h-72 flex-col gap-2.5 overflow-y-auto px-3 py-3 text-xs">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col gap-1.5 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-3 py-2 leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                >
                  {msg.content}
                </div>
                {msg.navigations && msg.navigations.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {msg.navigations.map((nav) => (
                      <button
                        key={`${msg.id}-${nav.path}`}
                        type="button"
                        onClick={() => {
                          goTo(nav.path);
                        }}
                        title={nav.reason}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                      >
                        {nav.label} &rarr;
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
            {sending ? <p className="text-xs text-slate-500">Thinking with Gemini...</p> : null}
          </div>

          {error ? (
            <p
              role="alert"
              className="border-t border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700"
            >
              {error}
            </p>
          ) : null}

          <form
            onSubmit={(e) => {
              void handleSend(e);
            }}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-2.5"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
              }}
              placeholder={user ? 'Ask or say where to go...' : 'Log in for AI chat...'}
              aria-label="Assistant message"
              maxLength={1500}
              className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || input.trim().length === 0}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </section>
      ) : null}

      <button
        type="button"
        onClick={() => {
          setOpen((prev) => !prev);
        }}
        aria-label={open ? 'Close assistant chat' : 'Open assistant chat'}
        aria-expanded={open}
        className="flex items-center gap-2 rounded-full bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
      >
        <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-emerald-300" />
        Ask Webplanner
      </button>
    </div>
  );
}
