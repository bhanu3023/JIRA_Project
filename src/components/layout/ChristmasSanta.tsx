'use client';

// Santa in his sleigh, pulled by two reindeer, flying along the bottom of
// the screen -- off one edge and back in from the other -- during the festive season and dropping presents
// from the back of the sleigh as he goes. Drag the sleigh anywhere: the
// moment it's let go it keeps flying, gliding back down to the bottom.
// The small x (on hover) hides it until the page is reloaded.
// Pure SVG + CSS, no image assets.
import { useEffect, useRef, useState } from 'react';
import { useFestive } from '@/lib/festive';

// Where the close button used to remember "hidden for the season"; only
// cleared now, so anyone who hid Santa before sees him again.
const OLD_HIDE_KEY = 'santa_hidden_season';
const W = 210;            // sleigh + reindeer, on screen
const H = 80;
const GROUND = 44;        // how high above the bottom edge it flies
const SPEED = 70;         // px per second
const GIFT_EVERY_MS = 700;
const RETURN_RATE = 6;    // how fast it glides back down after a drag (1/s)
const TYPING_GRACE_MS = 1500; // how long after leaving a field before he comes back
// Input types that aren't typing, so focusing them doesn't hide Santa.
const NON_TEXT_INPUTS = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden']);

// True when the focused element is somewhere the user types or picks a value.
function isTypingTarget(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(((el as HTMLInputElement).type || 'text').toLowerCase());
  return false;
}
const GIFT_COLORS: [string, string][] = [['#e53e3e', '#f6c343'], ['#22a06b', '#ffffff'], ['#4a69e2', '#f6c343'], ['#8b5cf6', '#ffffff'], ['#f97316', '#22a06b'], ['#ec4899', '#ffffff']];

const CSS = `
.sleigh-svg .rd-leg { transform-box: view-box; }
.sleigh-moving .rd-leg-a { animation: rd-gallop 0.36s ease-in-out infinite alternate; }
.sleigh-moving .rd-leg-b { animation: rd-gallop 0.36s ease-in-out infinite alternate-reverse; }
.sleigh-moving .rd-body  { animation: rd-bob 0.18s ease-in-out infinite alternate; }
@keyframes rd-gallop { from { transform: rotate(-28deg); } to { transform: rotate(28deg); } }
@keyframes rd-bob { from { transform: translateY(0); } to { transform: translateY(-2px); } }
@keyframes santa-gift-fall {
  0%   { transform: translate(0, 0) rotate(0deg); opacity: 1; }
  80%  { transform: translate(var(--dx), var(--dy)) rotate(var(--rot)); opacity: 1; }
  100% { transform: translate(var(--dx), var(--dy)) rotate(var(--rot)); opacity: 0; }
}
@keyframes santa-pop { from { opacity: 0; transform: translate(-50%, 4px) scale(0.9); } to { opacity: 1; transform: translate(-50%, 0); } }
@media (prefers-reduced-motion: reduce) {
  .sleigh-moving .rd-leg, .sleigh-moving .rd-body { animation: none; }
}
`;

// One reindeer, its body starting at x = ox. `nose` sets the nose colour.
function Reindeer({ ox, nose }: { ox: number; nose: string }) {
  const leg = (x: number, cls: string) => (
    <g className={`rd-leg ${cls}`} style={{ transformOrigin: `${ox + x}px 54px` }}>
      <path d={`M${ox + x} 54 L${ox + x} 70`} stroke="#7a4a22" strokeWidth="3.2" strokeLinecap="round" />
      <path d={`M${ox + x - 1.5} 70 h3.5`} stroke="#2b1a0e" strokeWidth="3" strokeLinecap="round" />
    </g>
  );
  return (
    <g className="rd-body">
      {leg(10, 'rd-leg-a')}
      {leg(15, 'rd-leg-b')}
      {leg(30, 'rd-leg-b')}
      {leg(35, 'rd-leg-a')}
      {/* tail */}
      <ellipse cx={ox + 3} cy="45" rx="3" ry="2.2" fill="#ffffff" />
      {/* body and harness */}
      <ellipse cx={ox + 22} cy="48" rx="19" ry="9" fill="#a0672f" />
      <path d={`M${ox + 18} 40 Q${ox + 20} 48 ${ox + 18} 57`} stroke="#c81e1e" strokeWidth="3.5" fill="none" />
      <circle cx={ox + 19} cy="52" r="1.8" fill="#f6c343" />
      {/* neck and head */}
      <path d={`M${ox + 34} 44 Q${ox + 38} 34 ${ox + 42} 30 L${ox + 47} 34 Q${ox + 43} 42 ${ox + 40} 50 Z`} fill="#a0672f" />
      <ellipse cx={ox + 47} cy="30" rx="7.5" ry="5.5" fill="#a0672f" />
      <ellipse cx={ox + 50} cy="32" rx="4.5" ry="3.2" fill="#c08a52" />
      <path d={`M${ox + 42} 26 l-4 -3 l1 4 z`} fill="#7a4a22" />
      {/* antlers */}
      <path d={`M${ox + 44} 25 L${ox + 41} 15 M${ox + 42} 19 L${ox + 37} 17 M${ox + 41} 15 L${ox + 44} 11 M${ox + 47} 25 L${ox + 49} 15 M${ox + 48.5} 19 L${ox + 53} 16 M${ox + 49} 15 L${ox + 47} 11`}
        stroke="#6b3f1d" strokeWidth="1.8" strokeLinecap="round" fill="none" />
      <circle cx={ox + 47} cy="28" r="1.2" fill="#1f2937" />
      <circle cx={ox + 54.5} cy="31" r="2.4" fill={nose} />
    </g>
  );
}

function SleighSvg() {
  return (
    <svg className="sleigh-svg" viewBox="0 0 230 86" width={W} height={H} aria-hidden="true" style={{ overflow: 'visible' }}>
      {/* reins from Santa's hands to both reindeer */}
      <path d="M80 44 Q112 38 132 45 Q158 40 186 45" stroke="#7c4a1e" strokeWidth="1.4" fill="none" />
      <Reindeer ox={124} nose="#2b1a0e" />
      <Reindeer ox={172} nose="#e0283e" />

      {/* gift bag in the back of the sleigh, presents peeking out */}
      <rect x="12" y="14" width="12" height="11" rx="1.5" fill="#22a06b" />
      <rect x="17" y="14" width="2.5" height="11" fill="#f6c343" />
      <rect x="23" y="18" width="11" height="9" rx="1.5" fill="#4a69e2" />
      <rect x="27.5" y="18" width="2.5" height="9" fill="#ffffff" />
      <path d="M8 46 Q4 26 14 24 Q26 21 38 25 Q44 34 40 46 Z" fill="#a16207" />
      <path d="M12 25 Q24 20 38 25" stroke="#713f12" strokeWidth="3" fill="none" strokeLinecap="round" />

      {/* Santa, sitting */}
      <ellipse cx="60" cy="44" rx="15" ry="12" fill="#dc2626" />
      <path d="M68 42 Q76 42 80 44" stroke="#dc2626" strokeWidth="6" strokeLinecap="round" fill="none" />
      <circle cx="81" cy="44" r="3.6" fill="#111827" />
      <circle cx="63" cy="26" r="9.5" fill="#fcd9b6" />
      <path d="M53 27 Q54 44 64 44 Q73 43 73 29 Q69 34 63 34 Q57 34 53 27 Z" fill="#ffffff" />
      <path d="M57 31 Q61 28 64.5 31 Q68 28 71 31 Q68 34 64.5 32.5 Q61 34 57 31 Z" fill="#f1f5f9" />
      <circle cx="66.5" cy="23.5" r="1.2" fill="#1f2937" />
      <circle cx="69.5" cy="28" r="2" fill="#ef8a8a" />
      <circle cx="60" cy="27.5" r="1.8" fill="#f9a8a8" opacity="0.8" />
      <path d="M54 20 C55 9 66 5 72 12 C70 10 60 8 56 14 C52 14 46 16 44 22 L50 22 Z" fill="#dc2626" />
      <circle cx="44" cy="22.5" r="3.4" fill="#ffffff" />
      <rect x="52" y="17.5" width="21" height="5.5" rx="2.75" fill="#ffffff" />

      {/* the sleigh itself, with gold trim and runners */}
      <path d="M4 38 Q2 66 22 70 H100 Q114 70 116 56 Q117 50 112 48 Q104 54 92 54 H46 Q34 54 30 38 Z" fill="#c81e1e" />
      <path d="M8 62 H108" stroke="#f6c343" strokeWidth="2" />
      <path d="M4 38 Q2 36 6 34 Q30 32 30 38" fill="#f6c343" />
      <path d="M28 70 V78 M90 70 V78" stroke="#d4a017" strokeWidth="3" />
      <path d="M6 78 H104 Q120 78 122 66" stroke="#d4a017" strokeWidth="3.5" fill="none" strokeLinecap="round" />
    </svg>
  );
}

function GiftSvg({ box, ribbon }: { box: string; ribbon: string }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <rect x="1" y="5" width="14" height="10" rx="1.5" fill={box} />
      <rect x="0" y="3" width="16" height="3.5" rx="1" fill={box} />
      <rect x="6.75" y="3" width="2.5" height="12" fill={ribbon} />
      <path d="M8 3 Q4 -1 3.5 2 Q4 3.5 8 3 Q12 3.5 12.5 2 Q12 -1 8 3 Z" fill={ribbon} />
    </svg>
  );
}

type Mode = 'fly' | 'drag' | 'return';
type Gift = { id: number; x: number; y: number; dx: number; dy: number; rot: number; colors: [string, string] };

export default function ChristmasSanta() {
  // The season and the profile menu's holiday-effects switch (lib/festive).
  const festive = useFestive();
  const [notHidden, setNotHidden] = useState(true);
  const visible = festive && notHidden;
  const [dragging, setDragging] = useState(false);
  const [greeting, setGreeting] = useState(false);
  const [gifts, setGifts] = useState<Gift[]>([]);
  const sleighRef = useRef<HTMLDivElement>(null);
  const st = useRef({ x: 0, y: 0, dir: -1 as 1 | -1, mode: 'fly' as Mode, grabDx: 0, grabDy: 0, ready: false });
  const greetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const giftId = useRef(0);
  // While the user is typing in a field Santa fades out and stops where he
  // is, so he never flies across what they're writing.
  const [typing, setTyping] = useState(false);
  const typingRef = useRef(false);

  useEffect(() => {
    try { localStorage.removeItem(OLD_HIDE_KEY); } catch {}
  }, []);

  useEffect(() => {
    let backTimer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      if (isTypingTarget(document.activeElement)) {
        if (backTimer) { clearTimeout(backTimer); backTimer = null; }
        typingRef.current = true;
        setTyping(true);
      } else if (typingRef.current && !backTimer) {
        // A short wait, so tabbing from one field to the next doesn't flash him.
        backTimer = setTimeout(() => {
          backTimer = null;
          if (isTypingTarget(document.activeElement)) return;
          typingRef.current = false;
          setTyping(false);
        }, TYPING_GRACE_MS);
      }
    };
    // focusout fires before the next element takes focus; check after it has.
    const onFocusOut = () => setTimeout(check, 0);
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', onFocusOut);
    check();
    return () => {
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', onFocusOut);
      if (backTimer) clearTimeout(backTimer);
    };
  }, []);

  // Flight loop: moves the sleigh by writing its transform directly, so the
  // page doesn't re-render every frame.
  useEffect(() => {
    if (!visible) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const s = st.current;
    // Flies off one edge of the screen and comes back in from the other,
    // always in the same direction. (Reduced motion: parked at the right.)
    const bounds = () => ({ maxX: Math.max(0, window.innerWidth - W - 112), homeY: window.innerHeight - H - GROUND });
    const advance = (dt: number) => {
      s.x += s.dir * SPEED * dt;
      if (s.dir === -1 && s.x < -W - 10) s.x = window.innerWidth + 10;
      else if (s.dir === 1 && s.x > window.innerWidth + 10) s.x = -W - 10;
    };
    if (!s.ready) {
      const { maxX, homeY } = bounds();
      s.x = maxX; s.y = homeY; s.ready = true;
    }
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { maxX, homeY } = bounds();
      if (typingRef.current && s.mode !== 'drag') {
        // Paused (and faded out) while the user types.
      } else if (s.mode === 'fly') {
        if (reduced) {
          s.x = maxX; s.y = homeY;
        } else {
          advance(dt);
          s.y = homeY + Math.sin(now / 320) * 3;
        }
      } else if (s.mode === 'return') {
        // Keeps flying straight away while it glides back down.
        if (!reduced) advance(dt);
        s.y += (homeY - s.y) * Math.min(1, dt * RETURN_RATE);
        if (Math.abs(homeY - s.y) < 1.5) { s.y = homeY; s.mode = 'fly'; }
      }
      if (sleighRef.current) sleighRef.current.style.transform = `translate(${s.x}px, ${s.y}px)`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Presents drop from the back of the sleigh while it flies.
    const drop = reduced ? null : setInterval(() => {
      if (s.mode !== 'fly' || document.hidden || typingRef.current) return;
      if (s.x < -20 || s.x > window.innerWidth - W + 20) return; // off screen
      const rearX = s.dir === 1 ? s.x + 14 : s.x + W - 30;
      const startY = s.y + 40;
      const colors = GIFT_COLORS[giftId.current % GIFT_COLORS.length];
      const gift: Gift = {
        id: ++giftId.current,
        x: rearX, y: startY,
        dx: -s.dir * (10 + Math.random() * 18),
        dy: Math.max(10, window.innerHeight - 18 - startY),
        rot: (Math.random() < 0.5 ? -1 : 1) * (120 + Math.random() * 200),
        colors,
      };
      setGifts((g) => [...g.slice(-15), gift]);
    }, GIFT_EVERY_MS);

    return () => {
      cancelAnimationFrame(raf);
      if (drop) clearInterval(drop);
    };
  }, [visible]);

  useEffect(() => () => {
    if (greetTimer.current) clearTimeout(greetTimer.current);
  }, []);

  if (!visible) return null;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = st.current;
    s.mode = 'drag';
    s.grabDx = e.clientX - s.x;
    s.grabDy = e.clientY - s.y;
    setDragging(true);
    setGreeting(true);
    if (greetTimer.current) clearTimeout(greetTimer.current);
    greetTimer.current = setTimeout(() => setGreeting(false), 1800);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = st.current;
    if (s.mode !== 'drag') return;
    s.x = Math.min(Math.max(e.clientX - s.grabDx, 0), window.innerWidth - W);
    s.y = Math.min(Math.max(e.clientY - s.grabDy, 0), window.innerHeight - H);
    if (sleighRef.current) sleighRef.current.style.transform = `translate(${s.x}px, ${s.y}px)`;
  };
  const onPointerUp = () => {
    const s = st.current;
    if (s.mode !== 'drag') return;
    s.mode = 'return';
    setDragging(false);
  };

  const hide = (e: React.MouseEvent) => {
    e.stopPropagation();
    setNotHidden(false);
  };

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {gifts.map((g) => (
        <div
          key={g.id}
          className="pointer-events-none fixed left-0 top-0 z-40"
          style={{ transform: `translate(${g.x}px, ${g.y}px)` }}
        >
          <div
            onAnimationEnd={() => setGifts((list) => list.filter((x) => x.id !== g.id))}
            style={{
              animation: 'santa-gift-fall 1.6s cubic-bezier(0.45, 0, 0.9, 0.6) forwards',
              ['--dx' as any]: `${g.dx}px`, ['--dy' as any]: `${g.dy}px`, ['--rot' as any]: `${g.rot}deg`,
            }}
          >
            <GiftSvg box={g.colors[0]} ribbon={g.colors[1]} />
          </div>
        </div>
      ))}
      <div
        ref={sleighRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        title="Drag me anywhere!"
        className={`group fixed left-0 top-0 z-40 select-none ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        style={{
          width: W, height: H, touchAction: 'none',
          opacity: typing ? 0 : 1,
          pointerEvents: typing ? 'none' : undefined,
          transition: 'opacity 0.3s ease',
        }}
        aria-hidden={typing || undefined}
      >
        {greeting && (
          <span
            className="pointer-events-none absolute -top-7 left-1/2 whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[12px] font-semibold text-red-600 shadow-md ring-1 ring-red-100"
            style={{ animation: 'santa-pop 0.25s ease-out forwards', transform: 'translateX(-50%)' }}
          >
            Ho ho ho! 🎁
          </span>
        )}
        {!dragging && (
          <button
            onPointerDown={(e) => e.stopPropagation()}
            onClick={hide}
            title="Hide Santa (he's back when you reload the page)"
            aria-label="Hide Santa"
            className="absolute -top-2 left-1/2 z-10 hidden h-5 w-5 -translate-x-1/2 items-center justify-center rounded-full bg-gray-800/70 text-[12px] leading-none text-white hover:bg-gray-900 group-hover:flex"
          >
            ×
          </button>
        )}
        {/* Drawn facing right; mirrored when flying left. */}
        <div className="sleigh-moving" style={{ transform: st.current.dir === -1 ? 'scaleX(-1)' : undefined }}>
          <SleighSvg />
        </div>
      </div>
    </>
  );
}
