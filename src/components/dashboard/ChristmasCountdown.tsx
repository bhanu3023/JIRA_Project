'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useFestive } from '@/lib/festive';

// Home-page Christmas card: shown from Dec 1 through Christmas Day, with a
// live countdown to Dec 25 (local time) and a gift that opens to a short
// personal note built from the person's own dashboard numbers. "x" hides it
// for the rest of the day; it follows the same Holiday lights & snow switch
// as the other decorations.
const DISMISS_KEY = 'xmas_countdown_hidden_on';

function todayStamp(d = new Date()) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function timeLeft(now: Date) {
  const target = new Date(now.getFullYear(), 11, 25, 0, 0, 0);
  const ms = Math.max(0, target.getTime() - now.getTime());
  const s = Math.floor(ms / 1000);
  return { days: Math.floor(s / 86400), hrs: Math.floor((s % 86400) / 3600), min: Math.floor((s % 3600) / 60), sec: s % 60 };
}

export default function ChristmasCountdown({ firstName, resolved, open }: { firstName?: string; resolved: number; open: number }) {
  const festive = useFestive();
  const [now, setNow] = useState<Date | null>(null);
  const [hidden, setHidden] = useState(false);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    try { setHidden(localStorage.getItem(DISMISS_KEY) === todayStamp()); } catch { /* storage blocked */ }
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (!festive || !now || hidden) return null;
  if (now.getMonth() !== 11 || now.getDate() > 25) return null;

  const isChristmas = now.getDate() === 25;
  const t = timeLeft(now);
  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, todayStamp()); } catch { /* storage blocked */ }
    setHidden(true);
  };

  const note = resolved > 0
    ? `You closed ${resolved.toLocaleString()} ticket${resolved === 1 ? '' : 's'} so far${open > 0 ? ` and have ${open} still moving` : ''}. Every one of them helped a customer. Thank you!`
    : 'Thank you for everything you brought to the team this year. Enjoy the holidays!';

  return (
    <section
      aria-label="Christmas countdown"
      className="relative overflow-hidden rounded-2xl text-white shadow-[0_10px_30px_-12px_rgba(49,24,140,0.55)]"
      style={{ background: 'radial-gradient(120% 140% at 15% 0%, #4b2bd1 0%, #2c1491 45%, #170a5c 100%)' }}
    >
      <style>{`
        @keyframes xc-twinkle{0%,100%{opacity:.25}50%{opacity:1}}
        @keyframes xc-wiggle{0%,86%,100%{transform:rotate(0)}89%{transform:rotate(-8deg)}92%{transform:rotate(7deg)}95%{transform:rotate(-4deg)}}
        @keyframes xc-pop{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}
        @keyframes xc-lid{to{transform:translateY(-10px) rotate(-14deg)}}
        @media (prefers-reduced-motion: reduce){.xc-anim{animation:none!important}}
      `}</style>

      {/* star field */}
      {Array.from({ length: 26 }).map((_, i) => (
        <span
          key={i}
          aria-hidden="true"
          className="xc-anim absolute rounded-full bg-white"
          style={{
            left: `${(i * 37) % 100}%`, top: `${(i * 53) % 88}%`,
            width: i % 5 === 0 ? 3 : 2, height: i % 5 === 0 ? 3 : 2,
            animation: `xc-twinkle ${2.2 + (i % 4) * 0.7}s ease-in-out ${(i % 7) * 0.4}s infinite`,
          }}
        />
      ))}

      {/* gift-wrap ribbon with bow, top-right corner */}
      <div aria-hidden="true" className="pointer-events-none absolute right-[22%] top-0 h-full w-3 bg-gradient-to-b from-amber-300 via-amber-400 to-amber-500/70 opacity-80" />
      <svg aria-hidden="true" viewBox="0 0 64 40" className="pointer-events-none absolute right-[22%] top-0 h-10 w-16 translate-x-[26px]">
        <path d="M32 18 C18 2, 4 8, 10 20 C14 28, 26 24, 32 18Z" fill="#fbbf24" stroke="#d97706" strokeWidth="1.5" />
        <path d="M32 18 C46 2, 60 8, 54 20 C50 28, 38 24, 32 18Z" fill="#fbbf24" stroke="#d97706" strokeWidth="1.5" />
        <circle cx="32" cy="18" r="5" fill="#f59e0b" stroke="#d97706" strokeWidth="1.5" />
      </svg>

      {/* snowy bottom edge */}
      <svg aria-hidden="true" viewBox="0 0 1200 40" preserveAspectRatio="none" className="pointer-events-none absolute bottom-0 left-0 h-6 w-full">
        <path d="M0 22 C120 8 220 30 360 18 S600 6 760 20 S1020 30 1200 14 V40 H0Z" fill="rgba(255,255,255,0.92)" />
      </svg>

      <button
        type="button"
        onClick={dismiss}
        aria-label="Hide for today"
        title="Hide for today"
        className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-white/80 ring-1 ring-white/20 transition-colors hover:bg-white/20 hover:text-white"
      >
        <X size={14} />
      </button>

      <div className="relative flex flex-wrap items-center gap-x-8 gap-y-5 px-6 pb-9 pt-6">
        {/* gift */}
        <button
          type="button"
          onClick={() => setOpened((o) => !o)}
          aria-expanded={opened}
          aria-label={opened ? 'Close the gift' : 'Open your gift'}
          className="group relative flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-white/5 ring-1 ring-white/10 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
        >
          {!opened && (
            <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-bold shadow">
              Open me!
            </span>
          )}
          <svg viewBox="0 0 48 48" className={`xc-anim h-12 w-12 ${opened ? '' : 'animate-[xc-wiggle_3.2s_ease-in-out_infinite]'}`}>
            <rect x="8" y="20" width="32" height="22" rx="3" fill="#e11d48" />
            <rect x="21" y="20" width="6" height="22" fill="#fbbf24" />
            <g className="xc-anim" style={opened ? { animation: 'xc-lid .35s ease-out forwards', transformOrigin: '8px 20px' } : undefined}>
              <rect x="6" y="14" width="36" height="8" rx="2" fill="#f43f5e" />
              <rect x="21" y="14" width="6" height="8" fill="#fbbf24" />
              <path d="M24 14 C16 4, 8 10, 14 14Z M24 14 C32 4, 40 10, 34 14Z" fill="#fbbf24" />
            </g>
          </svg>
        </button>

        {/* greeting + note */}
        <div className="min-w-[240px] flex-1">
          <h2 className="text-[22px] font-bold leading-tight tracking-tight">
            {isChristmas ? 'Merry Christmas' : 'Season’s greetings'}, <span className="text-amber-300">{firstName || 'friend'}!</span>
          </h2>
          {opened ? (
            <p key="note" className="xc-anim mt-2 max-w-xl animate-[xc-pop_.35s_ease-out] rounded-xl bg-white/10 px-4 py-2.5 text-[13.5px] leading-relaxed ring-1 ring-white/15">
              🎁 {note}
            </p>
          ) : (
            <p className="mt-2 text-[13.5px] text-indigo-100/90">
              A little something is waiting for you. <span className="font-semibold text-amber-300">Open the gift to see it.</span>
            </p>
          )}
        </div>

        {/* countdown */}
        {isChristmas ? (
          <div className="text-center">
            <p className="text-[28px]" aria-hidden="true">🎄</p>
            <p className="text-[13px] font-semibold uppercase tracking-[0.14em] text-amber-300">It’s Christmas Day!</p>
          </div>
        ) : (
          <div className="text-center" role="timer" aria-live="off">
            <div className="flex items-start gap-2">
              {([['Days', t.days], ['Hrs', t.hrs], ['Min', t.min], ['Sec', t.sec]] as const).map(([label, v], i) => (
                <div key={label} className="flex items-start gap-2">
                  {i > 0 && <span className="mt-2.5 text-[18px] font-bold text-white/40">:</span>}
                  <div>
                    <div className="flex h-12 w-14 items-center justify-center rounded-xl bg-white/10 text-[24px] font-bold tabular-nums ring-1 ring-white/15 backdrop-blur-sm">
                      {String(v).padStart(2, '0')}
                    </div>
                    <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-indigo-200/80">{label}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-amber-300">until Christmas Day</p>
          </div>
        )}
      </div>
    </section>
  );
}
