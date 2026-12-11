'use client';

// Santa with his gift bag, standing in the bottom-right corner during the
// festive season. Click him and he walks across the screen and back, saying
// "Ho ho ho!". The small x hides him for the rest of the season (saved in
// this browser). Pure SVG + CSS, no image assets.
import { useEffect, useState } from 'react';
import { isChristmasSeason } from '@/components/layout/christmas-season';

const HIDE_KEY = 'santa_hidden_season';
const SPEED_PX_PER_S = 120;
const SANTA_WIDTH = 96;

// The season a date belongs to, e.g. "2026" for Dec 2026 - 6 Jan 2027.
function seasonKey(now = new Date()) {
  return String(now.getMonth() === 11 ? now.getFullYear() : now.getFullYear() - 1);
}

const CSS = `
.santa-svg .santa-leg, .santa-svg .santa-arm { transform-box: view-box; }
.santa-walking .santa-leg-front { animation: santa-step 0.45s ease-in-out infinite alternate; }
.santa-walking .santa-leg-back  { animation: santa-step 0.45s ease-in-out infinite alternate-reverse; }
.santa-walking .santa-arm       { animation: santa-step 0.45s ease-in-out infinite alternate-reverse; }
.santa-walking .santa-body      { animation: santa-bob 0.225s ease-in-out infinite alternate; }
.santa-idle .santa-body         { animation: santa-breathe 2.4s ease-in-out infinite; }
@keyframes santa-step   { from { transform: rotate(-24deg); } to { transform: rotate(24deg); } }
@keyframes santa-bob    { from { transform: translateY(0); } to { transform: translateY(-3px); } }
@keyframes santa-breathe { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-1.5px); } }
@keyframes santa-pop    { from { opacity: 0; transform: translateY(4px) scale(0.9); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .santa-walking .santa-leg, .santa-walking .santa-arm, .santa-walking .santa-body, .santa-idle .santa-body { animation: none; }
}
`;

function SantaSvg() {
  return (
    <svg className="santa-svg" viewBox="0 0 110 130" width={SANTA_WIDTH} height={113} aria-hidden="true">
      {/* soft shadow */}
      <ellipse cx="52" cy="124" rx="34" ry="4" fill="rgba(0,0,0,0.15)" />
      <g className="santa-body">
        {/* gift bag over his shoulder, with presents peeking out */}
        <rect x="66" y="20" width="16" height="15" rx="2" fill="#22a06b" />
        <rect x="72.5" y="20" width="3" height="15" fill="#f6c343" />
        <rect x="80" y="25" width="15" height="12" rx="2" fill="#e53e3e" />
        <rect x="86" y="25" width="3" height="12" fill="#ffffff" />
        <path d="M62 38 Q56 70 70 86 Q86 96 101 83 Q110 62 99 38 Z" fill="#a16207" />
        <path d="M66 52 Q72 70 74 84" stroke="#854d0e" strokeWidth="2" fill="none" opacity="0.6" />
        <path d="M63 38 Q80 31 99 38" stroke="#713f12" strokeWidth="4" fill="none" strokeLinecap="round" />

        {/* legs and boots (pointing left, the way he walks) */}
        <g className="santa-leg santa-leg-back" style={{ transformOrigin: '49px 92px' }}>
          <rect x="45" y="90" width="9" height="21" fill="#b91c1c" />
          <path d="M42 109 h13 v8 h-20 a4 4 0 0 1 4 -8 z" fill="#111827" />
        </g>
        <g className="santa-leg santa-leg-front" style={{ transformOrigin: '38px 92px' }}>
          <rect x="34" y="90" width="9" height="21" fill="#dc2626" />
          <path d="M31 109 h13 v8 h-20 a4 4 0 0 1 4 -8 z" fill="#1f2937" />
        </g>

        {/* coat */}
        <ellipse cx="45" cy="71" rx="24" ry="24" fill="#dc2626" />
        <rect x="22" y="86" width="46" height="7" rx="3.5" fill="#ffffff" />
        <rect x="21.5" y="69" width="47" height="7" fill="#111827" />
        <rect x="39" y="68" width="10" height="9" rx="1.5" fill="none" stroke="#f6c343" strokeWidth="2.5" />

        {/* arm holding the bag */}
        <path d="M53 57 Q62 50 66 41" stroke="#dc2626" strokeWidth="9" strokeLinecap="round" fill="none" />
        <circle cx="66" cy="39.5" r="5" fill="#111827" />

        {/* swinging front arm */}
        <g className="santa-arm" style={{ transformOrigin: '34px 56px' }}>
          <path d="M34 56 Q26 66 25 76" stroke="#b91c1c" strokeWidth="8" strokeLinecap="round" fill="none" />
          <circle cx="25" cy="77.5" r="4.5" fill="#111827" />
        </g>

        {/* head */}
        <circle cx="40" cy="36" r="13" fill="#fcd9b6" />
        <path d="M26 37 Q27 61 41 61 Q55 59 54 39 Q48 46 40 46 Q32 46 26 37 Z" fill="#ffffff" />
        <path d="M30 42 Q35 38 40 42 Q45 38 50 42 Q45 46.5 40 44 Q35 46.5 30 42 Z" fill="#f1f5f9" />
        <circle cx="31" cy="37.5" r="2.2" fill="#f9a8a8" opacity="0.8" />
        <circle cx="34" cy="33" r="1.5" fill="#1f2937" />
        <circle cx="43" cy="33" r="1.5" fill="#1f2937" />
        <circle cx="38" cy="39" r="2.6" fill="#ef8a8a" />

        {/* hat, its tip falling back over the bag */}
        <path d="M27 27 C30 11 47 5 58 13 C64 18 67 24 67 30 L58 26 C55 21 52 22 52 27 Z" fill="#dc2626" />
        <circle cx="67" cy="31" r="4.5" fill="#ffffff" />
        <rect x="24" y="23.5" width="32" height="7" rx="3.5" fill="#ffffff" />
      </g>
    </svg>
  );
}

type Phase = 'idle' | 'out' | 'back';

export default function ChristmasSanta() {
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [offset, setOffset] = useState(0);
  const [duration, setDuration] = useState(0);
  const [greeting, setGreeting] = useState(false);

  // Decided after mount: the season and the "hidden" choice are per browser.
  useEffect(() => {
    let hidden = false;
    try { hidden = localStorage.getItem(HIDE_KEY) === seasonKey(); } catch {}
    setVisible(isChristmasSeason() && !hidden);
  }, []);

  if (!visible) return null;

  const walk = () => {
    if (phase !== 'idle') return;
    const distance = Math.max(0, window.innerWidth - SANTA_WIDTH - 40);
    setDuration(distance / SPEED_PX_PER_S);
    setGreeting(true);
    setTimeout(() => setGreeting(false), 2200);
    setPhase('out');
    setOffset(-distance);
  };

  const onArrive = (e: React.TransitionEvent) => {
    if (e.target !== e.currentTarget || e.propertyName !== 'transform') return;
    if (phase === 'out') { setPhase('back'); setOffset(0); }
    else if (phase === 'back') setPhase('idle');
  };

  const hide = (e: React.MouseEvent) => {
    e.stopPropagation();
    try { localStorage.setItem(HIDE_KEY, seasonKey()); } catch {}
    setVisible(false);
  };

  return (
    <div className="pointer-events-none fixed bottom-2 right-3 z-40 select-none">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div
        onTransitionEnd={onArrive}
        style={{ transform: `translateX(${offset}px)`, transition: `transform ${duration}s linear` }}
      >
        <div className="group pointer-events-auto relative">
          {greeting && (
            <span
              className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[12px] font-semibold text-red-600 shadow-md ring-1 ring-red-100"
              style={{ animation: 'santa-pop 0.25s ease-out' }}
            >
              Ho ho ho! 🎁
            </span>
          )}
          {phase === 'idle' && (
            <button
              onClick={hide}
              title="Hide Santa for this season"
              aria-label="Hide Santa"
              className="absolute -top-1 right-0 z-10 hidden h-5 w-5 items-center justify-center rounded-full bg-gray-800/70 text-[12px] leading-none text-white hover:bg-gray-900 group-hover:flex"
            >
              ×
            </button>
          )}
          <button
            onClick={walk}
            title={phase === 'idle' ? 'Click me!' : undefined}
            aria-label="Santa — click to make him walk"
            className={`block cursor-pointer ${phase === 'idle' ? 'santa-idle' : 'santa-walking'}`}
            // Facing left by default; turned around for the walk home.
            style={{ transform: phase === 'back' ? 'scaleX(-1)' : undefined }}
          >
            <SantaSvg />
          </button>
        </div>
      </div>
    </div>
  );
}
