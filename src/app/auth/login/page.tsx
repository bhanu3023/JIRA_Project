'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Check, Lock } from 'lucide-react';
import LoginShowcase from '@/components/auth/LoginShowcase';

const POINTS = [
  'Email, portal and agent requests land in one queue',
  'Tickets route themselves to L1, Dev, QA, Infra or Migration',
  'Every SLA clock visible before it breaches',
];

// Error codes the Microsoft sign-in callback (or Microsoft itself) can send back.
const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Sign-in was cancelled or access was denied. Please try again.',
  consent_required: 'Your Microsoft account needs permission to use this app. Please contact your administrator.',
  interaction_required: 'Microsoft needs you to sign in again. Please try again.',
  login_required: 'Microsoft needs you to sign in again. Please try again.',
  invalid_request: 'The sign-in request was not valid. Please try again.',
  temporarily_unavailable: 'Microsoft sign-in is temporarily unavailable. Please try again in a few minutes.',
  token_exchange_failed: 'Microsoft sign-in failed. Please try again.',
  missing_token: 'Sign-in could not be completed. Please try again.',
  account_not_found: 'No account found for this email. Please contact your administrator.',
  server_error: 'Something went wrong on our side while signing you in. Please try again.',
  unknown_error: 'Sign-in failed for an unknown reason. Please try again.',
};
function oauthErrorMessage(raw: string): string {
  const code = raw.trim();
  if (OAUTH_ERROR_MESSAGES[code]) return OAUTH_ERROR_MESSAGES[code];
  // Sentences written by our server (e.g. "No account found for <email>. ...") are shown as-is.
  if (code.includes(' ')) return code;
  return `Sign-in failed (${code}). Please try again or contact your administrator.`;
}

function LoginContent() {
  const [loading, setLoading] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const searchParams = useSearchParams();

  useEffect(() => {
    const err = searchParams.get('oauth_error');
    if (err) {
      let text = err;
      try { text = decodeURIComponent(err); } catch { /* already decoded */ }
      setOauthError(text);
    }
  }, [searchParams]);

  const handleMicrosoft = () => {
    setLoading(true);
    // ?next= (e.g. the Claude connector's /api/oauth/authorize step) brings
    // the person back where they started after signing in. Same-site paths
    // only -- never an absolute URL, so this can't become an open redirect.
    const next = searchParams.get('next') || '';
    const returnUrl = next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/dashboard';
    window.location.href = `/api/auth/oauth/microsoft?mode=login&returnUrl=${encodeURIComponent(returnUrl)}`;
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#f8fafc] text-slate-900">
      {/* ── Background: dotted grid + one soft blue glow ── */}
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        <div className="absolute inset-0 opacity-60 [background-image:radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:22px_22px] [mask-image:linear-gradient(to_bottom,black,transparent_85%)]" />
        <div className="absolute -right-32 top-24 h-[560px] w-[760px] rounded-full bg-[radial-gradient(closest-side,rgba(1,41,172,0.12),transparent)]" />
      </div>

      {/* ── Top bar ── */}
      <header className="relative z-10 mx-auto flex max-w-[1680px] items-center justify-between px-6 py-6 sm:px-10 lg:px-14">
        <div className="flex items-center gap-3">
          <img src="/neutara-logo.png" alt="Neutara" className="h-10 w-10 rounded-lg object-contain" />
          <div className="leading-tight">
            <p className="text-[15px] font-bold tracking-tight text-slate-900">Neutara Technologies</p>
            <p className="text-[12px] font-medium text-slate-400">Ticketing</p>
          </div>
        </div>
        <div className="hidden items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 sm:flex">
          <Lock size={13} className="text-slate-400" />
          <span className="text-[12.5px] font-medium text-slate-500">Secured by Microsoft</span>
        </div>
      </header>

      {/* ── Body ── */}
      <main className="relative z-10 mx-auto grid max-w-[1680px] grid-cols-1 items-center gap-12 px-6 pb-14 pt-6 sm:px-10 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:min-h-[calc(100vh-176px)] lg:gap-14 lg:px-14 lg:pt-0">
        {/* Left: copy + sign in */}
        <section className="min-w-0 max-w-[560px]">
          <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-[#0129AC]">Support, end to end</p>
          <h1 className="mt-5 text-[38px] font-bold leading-[1.1] tracking-[-0.025em] sm:text-[50px]">
            From the first email<br />
            to <span className="relative whitespace-nowrap text-[#0129AC]">resolved
              <svg className="absolute -bottom-2 left-0 h-3 w-full" viewBox="0 0 200 12" preserveAspectRatio="none" aria-hidden>
                <path d="M2 9 C 50 2, 150 2, 198 8" fill="none" stroke="#5BB8FF" strokeWidth="4" strokeLinecap="round" />
              </svg>
            </span>,<br />
            without the chase.
          </h1>

          <ul className="mt-8 space-y-3">
            {POINTS.map((p) => (
              <li key={p} className="flex items-start gap-3 text-[16px] text-slate-600">
                <span className="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-[#0129AC]/10 text-[#0129AC]">
                  <Check size={13} strokeWidth={3} />
                </span>
                {p}
              </li>
            ))}
          </ul>

          {/* Sign-in card */}
          <div className="mt-10 rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_10px_30px_-18px_rgba(15,23,42,0.25)]">
            <p className="text-[17px] font-bold">Sign in</p>
            <p className="mt-1 text-[13.5px] text-slate-500">Use your Neutara work account. Having trouble? Contact your administrator.</p>

            {oauthError && (
              <div className="mt-4 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3">
                <span className="flex-shrink-0 text-lg text-red-500">⚠️</span>
                <p className="text-[13px] text-red-700">{oauthErrorMessage(oauthError)}</p>
              </div>
            )}

            <button
              type="button"
              onClick={handleMicrosoft}
              disabled={loading}
              className="mt-5 flex w-full items-center justify-center gap-3 rounded-xl bg-[#0129AC] px-5 py-3.5 text-[15.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#0a35c9] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#0129AC]/25 disabled:cursor-not-allowed disabled:opacity-80"
            >
              {loading ? (
                <>
                  <svg className="h-5 w-5 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                  </svg>
                  Redirecting to Microsoft…
                </>
              ) : (
                <>
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-white">
                    <svg width="16" height="16" viewBox="0 0 21 21" fill="none">
                      <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                      <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                      <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                    </svg>
                  </span>
                  Continue with Microsoft
                </>
              )}
            </button>
          </div>

          <p className="mt-6 text-[12.5px] text-slate-400">© {new Date().getFullYear()} Neutara Technologies</p>
        </section>

        {/* Right: live board (desktop only) */}
        <section className="hidden min-w-0 lg:block">
          <LoginShowcase />
        </section>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen items-center justify-center bg-[#f8fafc]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-100 border-t-[#0129AC]" />
      </div>
    }>
      <LoginContent />
    </Suspense>
  );
}
