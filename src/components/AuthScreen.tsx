import React, { useEffect, useRef, useState } from 'react';
import { Github, Lock } from 'lucide-react';
import { api, isTrustedOAuthOrigin } from '../lib/api';

interface AuthScreenProps {
  onAuthenticated: () => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [githubConfigured, setGithubConfigured] = useState(false);
  const [redirectUri, setRedirectUri] = useState('');
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => {
    api
      .getAuthConfig()
      .then((cfg) => {
        setGithubConfigured(cfg.githubConfigured);
        setRedirectUri(cfg.redirectUri);
      })
      .catch(() => {
        // keep defaults
      });
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        setError(null);
        onAuthenticated();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        setError(event.data.error || 'OAuth sign-in failed.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onAuthenticated]);

  const handleGitHubSignIn = async () => {
    setError(null);
    setConnectingOAuth(true);
    try {
      const { url } = await api.getOAuthUrl();
      const popup = window.open(url, 'ledgerboard_oauth', 'width=600,height=700');
      if (!popup) {
        setConnectingOAuth(false);
        setError('Please allow popups for this site to sign in with GitHub.');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        try {
          const { connected } = await api.getAuthStatus();
          if (connected) onAuthenticated();
        } catch {
          // ignore transient errors
        }
      }, 500);
    } catch (err) {
      setConnectingOAuth(false);
      setError(err instanceof Error ? err.message : 'Unable to start GitHub sign-in.');
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'register') {
        await api.register({ name, email, password });
      } else {
        await api.login({ email, password });
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 text-center">
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[#1C2430]">
            LedgerBoard
          </h1>
          <p className="mt-2 text-[14px] text-[#5B6472]">
            Fast Kanban boards, team roles, and a linked decision log synced in real time.
          </p>
        </div>

        <div className="flat-card p-6">
          <button
            type="button"
            onClick={handleGitHubSignIn}
            disabled={!githubConfigured || connectingOAuth}
            className={`w-full h-10 px-4 rounded-lg border text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer ${
              githubConfigured
                ? 'bg-[#1C2430] border-[#1C2430] text-white hover:bg-[#2A3444] active:shadow-none shadow-[0_1px_2px_rgba(28,36,48,0.08)]'
                : 'bg-[#F0F2F5] border-[#E3E6EB] text-[#5B6472] cursor-not-allowed'
            }`}
          >
            <Github className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{connectingOAuth ? 'Signing in with GitHub...' : 'Continue with GitHub'}</span>
          </button>

          {!githubConfigured && (
            <p className="mt-2 text-[12px] text-[#5B6472] leading-relaxed">
              Add <code className="font-mono text-[11px] text-[#1C2430]">GITHUB_CLIENT_ID</code> and{' '}
              <code className="font-mono text-[11px] text-[#1C2430]">GITHUB_CLIENT_SECRET</code> in
              Settings &gt; Secrets to enable GitHub OAuth. Callback:{' '}
              <span className="font-mono text-[11px] text-[#1C2430] break-all">
                {redirectUri || `${window.location.origin}/auth/callback`}
              </span>
            </p>
          )}

          <div className="my-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-[#E3E6EB]" />
            <span className="text-[12px] text-[#5B6472]">or use email</span>
            <div className="h-px flex-1 bg-[#E3E6EB]" />
          </div>

          <div
            className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F0F2F5] mb-4"
            role="tablist"
            aria-label="Account mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`h-8 rounded-[6px] text-[13px] font-medium cursor-pointer ${
                mode === 'register'
                  ? 'bg-white text-[#1C2430] shadow-[0_1px_2px_rgba(28,36,48,0.06)]'
                  : 'text-[#5B6472] hover:text-[#1C2430]'
              }`}
            >
              Create account
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`h-8 rounded-[6px] text-[13px] font-medium cursor-pointer ${
                mode === 'login'
                  ? 'bg-white text-[#1C2430] shadow-[0_1px_2px_rgba(28,36,48,0.06)]'
                  : 'text-[#5B6472] hover:text-[#1C2430]'
              }`}
            >
              Sign in
            </button>
          </div>

          <form onSubmit={handleEmailSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-[13px] font-medium text-[#1C2430] mb-1">
                  Display name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Jordan Lee"
                  className="w-full h-10 px-3 rounded-lg bg-white border border-[#E3E6EB] text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-[13px] font-medium text-[#1C2430] mb-1">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full h-10 px-3 rounded-lg bg-white border border-[#E3E6EB] text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-[13px] font-medium text-[#1C2430] mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full h-10 px-3 rounded-lg bg-white border border-[#E3E6EB] text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="p-3 rounded-lg border border-[#F3C6C6] bg-[#FDF2F2] text-[13px] text-[#991B1B]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 px-4 rounded-lg bg-[#2F6FED] border border-[#2F6FED] text-white text-[14px] font-medium hover:bg-[#255CD0] active:shadow-none shadow-[0_1px_2px_rgba(47,111,237,0.2)] disabled:opacity-60 cursor-pointer"
            >
              {submitting
                ? mode === 'register'
                  ? 'Creating workspace...'
                  : 'Signing in...'
                : mode === 'register'
                  ? 'Create workspace'
                  : 'Sign in'}
            </button>
          </form>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-[12px] text-[#5B6472]">
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Every account starts with a private solo workspace.</span>
          </p>
        </div>
      </div>
    </div>
  );
}
