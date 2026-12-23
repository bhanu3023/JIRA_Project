'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, Users, ShieldCheck, History, Mail, MessageSquare, FileText } from 'lucide-react';
import LoginShowcase from '@/components/auth/LoginShowcase';

const FEATURES = [
  { icon: Users,       label: 'Smart assignment', tint: '#ede9fe', color: '#7c3aed' },
  { icon: ShieldCheck, label: 'SLA tracking',     tint: '#dcfce7', color: '#16a34a' },
  { icon: History,     label: 'Full audit history', tint: '#e0f2fe', color: '#0284c7' },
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

function greetingFor(h: number) {
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

// Greeting + clock are client-only (null on the server render) so the
// server's time/time zone can never cause a hydration mismatch.
function useGreeting() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      const parts = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' }).formatToParts(now);
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
      setText(`${greetingFor(now.getHours())} · ${get('hour')}:${get('minute')} ${get('timeZoneName')}`.trim());
    };
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);
  return text;
}

function LoginContent() {
  const [loading, setLoading] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const greeting = useGreeting();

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
    <div className="relative min-h-screen overflow-hidden bg-[#f6f5fb] text-[#0f0b2e]">
      {/* ── Background: lavender mesh, faint lines, outline icons ── */}
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        <div className="absolute -right-40 -top-40 h-[720px] w-[720px] rounded-full bg-[radial-gradient(circle,rgba(196,181,253,0.45)_0%,transparent_65%)]" />
        <div className="absolute -bottom-60 right-1/4 h-[620px] w-[620px] rounded-full bg-[radial-gradient(circle,rgba(216,180,254,0.30)_0%,transparent_65%)]" />
        <div className="absolute -left-40 bottom-0 h-[520px] w-[520px] rounded-full bg-[radial-gradient(circle,rgba(167,243,208,0.25)_0%,transparent_65%)]" />
        <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox="0 0 100 100">
          <g stroke="#0f0b2e" strokeOpacity="0.06" strokeWidth="0.08" fill="none">
            <line x1="0" y1="20" x2="36" y2="0" />
            <line x1="49" y1="0" x2="54" y2="30" />
            <line x1="74" y1="0" x2="100" y2="44" />
            <line x1="0" y1="96" x2="56" y2="72" />
            <line x1="88" y1="40" x2="100" y2="70" />
          </g>
        </svg>
        <Mail className="absolute right-[27%] top-[19%] text-sky-300/60" size={28} strokeWidth={1.5} />
        <MessageSquare className="absolute left-[46%] top-[30%] hidden text-emerald-300/60 lg:block" size={28} strokeWidth={1.5} />
        <FileText className="absolute left-[36%] top-[92%] hidden text-pink-300/60 lg:block" size={28} strokeWidth={1.5} />
        <FileText className="absolute left-[14%] top-[13%] text-sky-300/50" size={24} strokeWidth={1.5} />
      </div>

      {/* ── Top bar ── */}
      <header className="relative z-10 mx-auto flex max-w-[1720px] items-center justify-between px-6 pt-8 sm:px-10 lg:px-16">
        <div className="flex items-center gap-4">
          <img src="/neutara-logo.png" alt="Neutara" className="h-12 w-12 rounded-xl object-contain" />
          <div className="leading-tight">
            <p className="text-[18px] font-extrabold tracking-tight text-[#2c1491]">Neutara Technologies</p>
          </div>
          <span className="h-9 w-px bg-gray-300" />
          <span className="text-[18px] font-semibold text-[#0f0b2e]">Ticketing</span>
        </div>
        <p className="hidden text-[15px] text-gray-500 sm:block">© {new Date().getFullYear()} <span className="font-semibold text-[#0f0b2e]">Neutara Technologies</span></p>
      </header>

      {/* ── Body ── */}
      <main className="relative z-10 mx-auto grid max-w-[1720px] grid-cols-1 items-center gap-12 px-6 pb-12 pt-10 sm:px-10 lg:grid-cols-[1fr_1.1fr] lg:gap-16 lg:px-16 lg:pt-6">
        {/* Left: hero + sign in */}
        <section className="min-w-0 max-w-[680px]">
          <div className="inline-flex min-h-[40px] items-center gap-2.5 rounded-full border border-gray-200 bg-white/80 px-4 py-2 shadow-sm backdrop-blur">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 ring-4 ring-emerald-100" />
            <span className="text-[15px] font-medium">{greeting ?? 'Welcome back'}</span>
          </div>

          <h1 className="mt-10 font-extrabold leading-[1.02] tracking-[-0.035em] text-[44px] sm:text-[60px] xl:text-[72px]">
            Every request.
            <span className="block bg-gradient-to-r from-[#6d28d9] to-[#8b2be2] bg-clip-text text-transparent">One support desk.</span>
          </h1>

          <p className="mt-8 max-w-[600px] text-[18px] leading-relaxed text-gray-500 sm:text-[21px]">
            Capture tickets from email, portal and agents, route them to the right queue, and keep every SLA in sight.
          </p>

          {oauthError && (
            <div className="mt-8 flex max-w-[520px] items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3">
              <span className="flex-shrink-0 text-lg text-red-500">⚠️</span>
              <p className="text-[13px] text-red-700">
                {oauthErrorMessage(oauthError)}
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={handleMicrosoft}
            disabled={loading}
            className="group mt-10 flex w-full max-w-[460px] items-center gap-5 rounded-[22px] bg-gradient-to-r from-[#3b0ca3] via-[#4f1fd6] to-[#6d28f0] py-4 pl-4 pr-8 text-white shadow-[0_18px_40px_-12px_rgba(91,33,182,0.65)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_24px_50px_-12px_rgba(91,33,182,0.75)] disabled:cursor-not-allowed disabled:opacity-80 disabled:hover:translate-y-0"
          >
            <span className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-white">
              {loading ? (
                <svg className="h-6 w-6 animate-spin text-[#4f1fd6]" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                </svg>
              ) : (
                <svg width="26" height="26" viewBox="0 0 21 21" fill="none">
                  <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                  <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                  <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                  <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                </svg>
              )}
            </span>
            <span className="flex-1 text-left text-[19px] font-bold sm:text-[22px]">
              {loading ? 'Redirecting to Microsoft…' : 'Sign in with Microsoft'}
            </span>
            {!loading && <ArrowRight className="flex-shrink-0 transition-transform duration-200 group-hover:translate-x-1" size={26} strokeWidth={2.4} />}
          </button>

          <p className="mt-6 max-w-[600px] text-[16px] leading-relaxed text-gray-500 sm:text-[18px]">
            Use your Neutara work account. Having trouble? Contact your administrator.
          </p>

          <div className="mt-10 flex flex-wrap gap-3">
            {FEATURES.map(({ icon: Icon, label, tint, color }) => (
              <div key={label} className="flex items-center gap-3 rounded-2xl border border-gray-100 bg-white/90 py-3 pl-3 pr-5 shadow-sm">
                <span className="flex h-9 w-9 items-center justify-center rounded-full" style={{ background: tint, color }}>
                  <Icon size={17} />
                </span>
                <span className="text-[15px] font-semibold">{label}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Right: showcase (desktop only) */}
        <section className="hidden lg:block">
          <LoginShowcase />
        </section>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen items-center justify-center bg-[#f6f5fb]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-violet-100 border-t-violet-600" />
      </div>
    }>
      <LoginContent />
    </Suspense>
  );
}
