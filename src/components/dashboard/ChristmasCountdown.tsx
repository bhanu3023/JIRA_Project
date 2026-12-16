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

// Gifts, sweets and stars pop up out of the box and tumble down the screen.
// Drawn in a fixed layer on <body> so the card's rounded clipping doesn't cut
// them off; each piece removes itself when its fall finishes.
const GIFT_PIECES = ['🎁', '🎁', '🎁', '🍬', '🍭', '⭐', '🎄', '🧸', '🍪', '❄️', '🔔', '🎀'];

function burstGifts(from: HTMLElement) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = from.getBoundingClientRect();
  const x0 = r.left + r.width / 2;
  const y0 = r.top + r.height * 0.35;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10000;overflow:hidden';
  document.body.appendChild(layer);

  const count = 26;
  let left = count;
  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.textContent = GIFT_PIECES[i % GIFT_PIECES.length];
    const size = 18 + Math.random() * 16;
    el.style.cssText = `position:absolute;left:${x0}px;top:${y0}px;font-size:${size}px;line-height:1;will-change:transform,opacity`;
    layer.appendChild(el);

    const angle = (-90 + (Math.random() - 0.5) * 140) * (Math.PI / 180);
    const power = 140 + Math.random() * 160;
    const dx = Math.cos(angle) * power;
    const peak = Math.sin(angle) * power; // negative = up
    const fall = window.innerHeight - y0 + 60;
    const spin = (Math.random() - 0.5) * 720;
    const duration = 1500 + Math.random() * 900;

    el.animate(
      [
        { transform: 'translate(-50%,-50%) scale(0.3) rotate(0deg)', opacity: 0 },
        { transform: `translate(calc(-50% + ${dx * 0.55}px), calc(-50% + ${peak}px)) scale(1) rotate(${spin * 0.3}deg)`, opacity: 1, offset: 0.28 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${fall}px)) scale(0.95) rotate(${spin}deg)`, opacity: 0.9 },
      ],
      { duration, easing: 'cubic-bezier(.25,.6,.45,1)', delay: i * 18, fill: 'forwards' },
    ).onfinish = () => {
      el.remove();
      if (--left === 0) layer.remove();
    };
  }
}

// Small decorated tree: layered green tiers, gold tinsel, twinkling coloured
// lights on staggered timers, a glowing star and two presents underneath.
const TREE_LIGHTS: [number, number, string][] = [
  [20, 15, '#ef4444'], [15, 21, '#38bdf8'], [25, 22, '#facc15'],
  [12, 28, '#f472b6'], [20, 29, '#22d3ee'], [28, 28, '#f97316'],
  [9, 35, '#facc15'], [16, 36, '#ef4444'], [24, 36, '#a78bfa'], [31, 35, '#38bdf8'],
];

function LitTree() {
  return (
    <svg viewBox="0 0 40 50" width="30" height="38" aria-hidden="true" className="shrink-0 overflow-visible">
      <rect x="17.5" y="39" width="5" height="6" rx="1" fill="#7c4a1e" />
      <polygon points="20,6 30,19 10,19" fill="#166534" />
      <polygon points="20,12 33,27 7,27" fill="#15803d" />
      <polygon points="20,19 36,35 4,35" fill="#166534" />
      <polygon points="20,26 39,41 1,41" fill="#15803d" />
      <path d="M12 18 Q20 22 28 17" stroke="#fde68a" strokeWidth="0.9" fill="none" />
      <path d="M8 26 Q20 31 32 25" stroke="#fde68a" strokeWidth="0.9" fill="none" />
      <path d="M5 34 Q20 40 35 33" stroke="#fde68a" strokeWidth="0.9" fill="none" />
      {TREE_LIGHTS.map(([x, y, c], i) => (
        <circle key={i} className="xc-anim" cx={x} cy={y} r="1.5" fill={c}
          style={{ animation: `xc-twinkle 1.4s ease-in-out ${(i * 0.29) % 1.4}s infinite`, filter: `drop-shadow(0 0 1.5px ${c})` }} />
      ))}
      <polygon className="xc-anim" points="20,0 21.6,4 26,4 22.5,6.6 23.8,10.8 20,8.3 16.2,10.8 17.5,6.6 14,4 18.4,4"
        fill="#facc15" style={{ animation: 'xc-twinkle 2.4s ease-in-out infinite', filter: 'drop-shadow(0 0 3px #facc15)' }} />
      <rect x="4" y="42" width="8" height="7" rx="1" fill="#dc2626" />
      <rect x="7.3" y="42" width="1.4" height="7" fill="#fde68a" />
      <rect x="28" y="43.5" width="8" height="5.5" rx="1" fill="#2563eb" />
      <rect x="31.3" y="43.5" width="1.4" height="5.5" fill="#ffffff" />
    </svg>
  );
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

      {/* snowy bottom edge */}
      <svg aria-hidden="true" viewBox="0 0 1200 40" preserveAspectRatio="none" className="pointer-events-none absolute bottom-0 left-0 h-4 w-full">
        <path d="M0 26 C150 16 300 32 450 24 S750 14 900 24 S1100 30 1200 22 V40 H0Z" fill="rgba(255,255,255,0.14)" />
      </svg>

      <button
        type="button"
        onClick={dismiss}
        aria-label="Hide for today"
        title="Hide for today"
        className="absolute right-3.5 top-3.5 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-white/80 ring-1 ring-white/20 transition-colors hover:bg-white/20 hover:text-white"
      >
        <X size={14} />
      </button>

      <div className="relative flex flex-wrap items-center gap-x-8 gap-y-5 py-6 pl-6 pr-14">
        {/* gift */}
        <button
          type="button"
          onClick={(e) => {
            if (!opened) burstGifts(e.currentTarget);
            setOpened((o) => !o);
          }}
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
            <div className="mb-1 flex justify-center"><LitTree /></div>
            <p className="text-[13px] font-semibold uppercase tracking-[0.14em] text-amber-300">It’s Christmas Day!</p>
          </div>
        ) : (
          <div className="text-center" role="timer" aria-live="off">
            <div className="flex items-start gap-2">
              {([['Days', t.days], ['Hrs', t.hrs], ['Min', t.min], ['Sec', t.sec]] as const).map(([label, v], i) => (
                <div key={label} className="flex items-start gap-2">
                  {i > 0 && <span className="mt-3 text-[16px] font-bold text-white/35">:</span>}
                  <div>
                    <div className="flex h-12 w-14 items-center justify-center rounded-xl bg-white/10 text-[24px] font-bold tabular-nums ring-1 ring-white/15 backdrop-blur-sm">
                      {String(v).padStart(2, '0')}
                    </div>
                    <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-indigo-200/80">{label}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2 flex items-end justify-center gap-2 text-[12px] font-semibold uppercase tracking-[0.16em] text-amber-300/90">
              <LitTree />
              <span className="pb-1">Merry Christmas</span>
              <LitTree />
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
