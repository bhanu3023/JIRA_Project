'use client';

// A decorated Christmas tree standing in each bottom corner of the screen
// during the festive season: a glowing star, tinsel, twinkling ornaments and
// presents underneath. Click a tree and it tells a dad joke in a speech
// bubble -- setup first, punchline a beat later -- a different one each
// click, not repeating until all have been told. A "Click me" label sits
// above each tree so people know. Follows the same season and profile-menu
// switch as the lights, snow and Santa (lib/festive).
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useFestive } from '@/lib/festive';

export const TREE_W = 104;
const TREE_H = 150;

const CSS = `
.xtree-light { animation: xtree-twinkle 1.6s ease-in-out infinite; }
.xtree-star  { animation: xtree-glow 2.4s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
@keyframes xtree-twinkle { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@keyframes xtree-glow { 0%, 100% { transform: scale(1); filter: drop-shadow(0 0 2px #fde68a); } 50% { transform: scale(1.12); filter: drop-shadow(0 0 7px #facc15); } }
@keyframes xtree-bubble { from { opacity: 0; transform: translateY(6px) scale(0.92); } to { opacity: 1; transform: none; } }
.xtree-bubble { animation: xtree-bubble 0.22s ease-out both; }
@keyframes xtree-hop { 0%, 100% { transform: translate(-50%, 0); } 50% { transform: translate(-50%, -4px); } }
.xtree-label { animation: xtree-hop 1.4s ease-in-out infinite; }
@keyframes xtree-dot { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
.xtree-dot { animation: xtree-dot 0.9s ease-in-out infinite; font-size: 9px; }
@keyframes xtree-punch { from { opacity: 0; transform: scale(0.85); } 60% { transform: scale(1.06); } to { opacity: 1; transform: none; } }
.xtree-punch { animation: xtree-punch 0.35s ease-out both; transform-origin: left center; }
@media (prefers-reduced-motion: reduce) { .xtree-light, .xtree-star, .xtree-bubble, .xtree-label, .xtree-dot, .xtree-punch { animation: none; } }
`;

// Realistic pine: each tier is filled with hundreds of short needle strokes in
// several greens (darker at the core, lighter at the tips), drooping outward
// from the trunk line. Warm fairy lights hang on a thin wire that spirals
// round the tree, each with a soft glow, twinkling on staggered timers.
// Glass baubles with a highlight, a glowing star and presents finish it.
// Everything is generated from a fixed seed, so server and browser draw the
// same tree (no hydration mismatch).
function seeded(seed: number) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

type Needle = { x1: number; y1: number; x2: number; y2: number; c: string; w: number };
const NEEDLE_GREENS = ['#0b3d1f', '#0f4d27', '#14602f', '#1a7339', '#228644', '#2f9a52', '#3fae62'];

const NEEDLES: Needle[] = (() => {
  const rnd = seeded(20261225);
  const out: Needle[] = [];
  // tiers: [topY, bottomY, halfWidthAtBottom]
  const tiers: [number, number, number][] = [[14, 52, 26], [30, 76, 36], [48, 100, 44], [66, 124, 50]];
  for (const [top, bottom, half] of tiers) {
    const rows = Math.round((bottom - top) / 1.6);
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      const y = top + (bottom - top) * t;
      const w = half * t;
      const perSide = 2 + Math.round(t * 7);
      for (let side = -1; side <= 1; side += 2) {
        for (let k = 0; k < perSide; k++) {
          const startX = 52 + side * w * (k / perSide) * rnd();
          const reach = 4 + rnd() * 6;
          const endX = Math.min(52 + w, Math.max(52 - w, startX + side * reach));
          const droop = 1.5 + rnd() * 3 + t * 2;
          const outer = Math.abs(endX - 52) / Math.max(1, w);
          const shade = Math.min(NEEDLE_GREENS.length - 1, Math.floor(outer * 4 + rnd() * 3));
          out.push({ x1: startX, y1: y - rnd() * 1.5, x2: endX, y2: y + droop, c: NEEDLE_GREENS[shade], w: 0.7 + rnd() * 0.6 });
        }
      }
    }
  }
  return out;
})();

const FAIRY_WARM = ['#fff3c4', '#ffe08a', '#ffd166', '#fff7e0'];
// Points along a wire that wraps the tree in three loose swags.
const WIRE: [number, number][][] = [
  [[34, 44], [44, 49], [52, 50], [60, 49], [70, 43]],
  [[24, 68], [36, 74], [52, 76], [66, 74], [80, 67]],
  [[16, 92], [30, 99], [52, 101], [72, 98], [88, 91]],
  [[10, 114], [28, 121], [52, 123], [76, 120], [94, 113]],
];
const FAIRY: [number, number, string][] = WIRE.flatMap((swag, s) =>
  swag.map(([x, y], i) => [x, y + 1.5, FAIRY_WARM[(s + i) % FAIRY_WARM.length]] as [number, number, string]),
);
const BAUBLES: [number, number, string][] = [
  [46, 38, '#dc2626'], [58, 60, '#2563eb'], [40, 62, '#d4a017'], [62, 86, '#dc2626'],
  [36, 88, '#7c3aed'], [50, 110, '#d4a017'], [26, 108, '#2563eb'], [78, 106, '#dc2626'],
];

function TreeSvg({ mirror }: { mirror?: boolean }) {
  return (
    <svg viewBox="0 0 104 150" width={TREE_W} height={TREE_H} aria-hidden="true"
      style={{ transform: mirror ? 'scaleX(-1)' : undefined, overflow: 'visible' }}>
      <defs>
        <radialGradient id="xtree-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fff6d5" stopOpacity="0.95" />
          <stop offset="45%" stopColor="#ffd166" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#ffd166" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="xtree-shade" cx="50%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.28" />
        </radialGradient>
        <radialGradient id="xtree-glass" cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#fff" stopOpacity="0.85" />
          <stop offset="30%" stopColor="#fff" stopOpacity="0.15" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.25" />
        </radialGradient>
      </defs>
      {/* snow under the tree */}
      <ellipse cx="52" cy="144" rx="50" ry="6" fill="#ffffff" stroke="#e2e8f0" />
      {/* trunk */}
      <rect x="46" y="118" width="12" height="18" rx="2" fill="#6b3f1a" />
      <rect x="46" y="118" width="4" height="18" fill="#8a5a2b" opacity="0.6" />
      {/* dark body so gaps between needles read as depth, not holes */}
      <polygon points="52,14 78,52 26,52" fill="#0a3319" />
      <polygon points="52,30 88,76 16,76" fill="#0a3319" />
      <polygon points="52,48 96,100 8,100" fill="#0a3319" />
      <polygon points="52,66 102,124 2,124" fill="#0a3319" />
      {/* needles */}
      <g strokeLinecap="round">
        {NEEDLES.map((n, i) => (
          <line key={i} x1={n.x1} y1={n.y1} x2={n.x2} y2={n.y2} stroke={n.c} strokeWidth={n.w} />
        ))}
      </g>
      {/* soft shading toward the edges */}
      <polygon points="52,12 104,126 0,126" fill="url(#xtree-shade)" />
      {/* light wire */}
      {WIRE.map((pts, i) => (
        <polyline key={i} points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke="#1f2937" strokeWidth="0.5" opacity="0.7" />
      ))}
      {/* glass baubles */}
      {BAUBLES.map(([x, y, c], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r="3.6" fill={c} />
          <circle cx={x} cy={y} r="3.6" fill="url(#xtree-glass)" />
          <rect x={x - 1} y={y - 5} width="2" height="1.6" rx="0.4" fill="#d4af37" />
        </g>
      ))}
      {/* warm fairy lights with glow */}
      {FAIRY.map(([x, y, c], i) => (
        <g key={i} className="xtree-light" style={{ animationDelay: `${(i * 0.41) % 1.6}s` }}>
          <circle cx={x} cy={y} r="5.5" fill="url(#xtree-glow)" />
          <circle cx={x} cy={y} r="1.5" fill={c} />
        </g>
      ))}
      {/* star with halo */}
      <circle cx="52" cy="14" r="11" fill="url(#xtree-glow)" className="xtree-light" />
      <polygon className="xtree-star" points="52,2 56,12 67,12 58,18.5 61.5,29 52,23 42.5,29 46,18.5 37,12 48,12" fill="#facc15" stroke="#eab308" strokeWidth="1" />
      {/* presents */}
      <rect x="14" y="124" width="22" height="18" rx="2" fill="#dc2626" />
      <rect x="23.5" y="124" width="3" height="18" fill="#fde68a" />
      <rect x="14" y="131" width="22" height="3" fill="#fde68a" />
      <rect x="66" y="128" width="18" height="14" rx="2" fill="#2563eb" />
      <rect x="73.5" y="128" width="3" height="14" fill="#ffffff" />
      <rect x="84" y="132" width="14" height="10" rx="1.5" fill="#9333ea" />
      <rect x="89.5" y="132" width="3" height="10" fill="#fde68a" />
    </svg>
  );
}

// Everyday dad jokes anyone gets on first read, told in two beats: the
// setup first, the punchline a moment later.
const JOKES: [string, string][] = [
  ['Why don’t eggs tell jokes?', 'They’d crack each other up.'],
  ['I told my wife she was drawing her eyebrows too high.', 'She looked surprised.'],
  ['I’m reading a book about anti-gravity.', 'It’s impossible to put down.'],
  ['I used to play piano by ear.', 'Now I use my hands.'],
  ['Why did the scarecrow win an award?', 'He was outstanding in his field.'],
  ['What do you call a fake noodle?', 'An impasta.'],
  ['I don’t trust stairs.', 'They’re always up to something.'],
  ['Why can’t a bicycle stand up on its own?', 'It’s two tired.'],
  ['What do you call a bear with no teeth?', 'A gummy bear.'],
  ['Why did the maths book look so sad?', 'It had too many problems.'],
  ['What do you call cheese that isn’t yours?', 'Nacho cheese.'],
  ['Why don’t skeletons fight each other?', 'They don’t have the guts.'],
  ['I asked my dog what two minus two is.', 'He said nothing.'],
  ['Why did the coffee call the police?', 'It got mugged.'],
  ['What did the ocean say to the beach?', 'Nothing. It just waved.'],
  ['How do you plan a party in space?', 'You planet.'],
  ['My boss told me to have a good day.', 'So I went home.'],
  ['I’m on a seafood diet.', 'I see food and I eat it.'],
  ['Why don’t scientists trust atoms?', 'Because they make up everything.'],
  ['What did one wall say to the other wall?', '“I’ll meet you at the corner.”'],
  ['Why did the tomato turn red?', 'It saw the salad dressing.'],
  ['What do you call a sleeping bull?', 'A bulldozer.'],
  ['Why did the cookie go to the doctor?', 'It was feeling crummy.'],
  ['What do you call a snowman in summer?', 'A puddle.'],
  ['Why did the Christmas tree go to the barber?', 'It needed a trim.'],
  ['Parallel lines have so much in common.', 'It’s a shame they’ll never meet.'],
  ['I told a chemistry joke.', 'There was no reaction.'],
  ['Why do cows wear bells?', 'Because their horns don’t work.'],
  ['What’s orange and sounds like a parrot?', 'A carrot.'],
  ['I got hit on the head with a can of soda.', 'Luckily it was a soft drink.'],
  ['Why did the picture go to jail?', 'It was framed.'],
  ['Why was the computer cold?', 'It left its Windows open.'],
];
const PUNCHLINE_MS = 1300;  // pause before the punchline
const BUBBLE_MS = 9000;     // how long the punchline stays up

// Deals jokes in a shuffled order, reshuffling once all have been told (and
// never repeating the last joke across a reshuffle).
function useJokeDeck() {
  const deck = useRef<number[]>([]);
  const lastJoke = useRef(-1);
  return () => {
    if (!deck.current.length) {
      const order = JOKES.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      if (order[order.length - 1] === lastJoke.current) order.unshift(order.pop()!);
      deck.current = order;
    }
    lastJoke.current = deck.current.pop()!;
    return JOKES[lastJoke.current];
  };
}

type Side = 'left' | 'right';
type Bubble = { side: Side; setup: string; punchline: string; revealed: boolean; n: number };

// Each tree can be dragged sideways along the bottom of the screen. Its spot
// is kept as the distance from its own corner (left tree from the left edge,
// right tree from the right edge) and remembered in this browser.
const EDGE = 4;            // closest a tree sits to the screen edge
const DRAG_PX = 5;         // movement past this is a drag, not a click
const BUBBLE_MAX_W = 270;
const POS_KEY = 'xtree-pos';
type Pos = Record<Side, number>;

function clampPos(px: number) {
  const max = typeof window === 'undefined' ? px : Math.max(EDGE, window.innerWidth - TREE_W - EDGE);
  return Math.min(max, Math.max(EDGE, px));
}

function SpeechBubble({ side, offset, onClick, children }: { side: Side; offset: number; onClick: () => void; children: ReactNode }) {
  // Keep the bubble on screen when its tree has been dragged to the far side.
  const maxOffset = typeof window === 'undefined' ? offset : Math.max(8, window.innerWidth - BUBBLE_MAX_W - 8);
  const edge = Math.min(offset + 8, maxOffset);
  return (
    <div
      role="status"
      onClick={onClick}
      className={`xtree-bubble fixed z-50 max-w-[270px] cursor-pointer rounded-2xl bg-white px-3.5 py-2.5 text-[13px] leading-snug text-gray-800 shadow-lg ring-1 ring-green-200 ${side === 'left' ? 'origin-bottom-left' : 'origin-bottom-right'}`}
      style={{ bottom: TREE_H + 8, [side]: edge }}
    >
      {children}
      {/* tail pointing down at the tree */}
      <span className={`absolute -bottom-1.5 h-3 w-3 rotate-45 bg-white ring-1 ring-green-200 [clip-path:polygon(100%_0,100%_100%,0_100%)] ${side === 'left' ? 'left-10' : 'right-10'}`} />
    </div>
  );
}

export default function ChristmasTrees() {
  const festive = useFestive();
  const nextJoke = useJokeDeck();
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (fn: () => void, ms: number) => { timers.current.push(setTimeout(fn, ms)); };
  const clearTimers = () => { timers.current.forEach(clearTimeout); timers.current = []; };

  useEffect(() => clearTimers, []);

  const [pos, setPos] = useState<Pos>({ left: EDGE, right: EDGE });
  const drag = useRef<{ side: Side; startX: number; startPos: number; moved: boolean; id: number } | null>(null);
  const justDragged = useRef(false);

  // Restore saved spots after mount (not during render, so server and browser
  // agree), and pull trees back on screen when the window shrinks.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (saved && typeof saved.left === 'number' && typeof saved.right === 'number') {
        setPos({ left: clampPos(saved.left), right: clampPos(saved.right) });
      }
    } catch { /* ignore a bad saved value */ }
    const onResize = () => setPos((p) => ({ left: clampPos(p.left), right: clampPos(p.right) }));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (!festive) return null;

  const onPointerDown = (side: Side) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    drag.current = { side, startX: e.clientX, startPos: pos[side], moved: false, id: e.pointerId };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.moved) {
      if (Math.abs(dx) < DRAG_PX) return;
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    // Left tree moves with the pointer; the right tree is measured from the
    // right edge, so its distance grows as the pointer moves left.
    const next = clampPos(d.startPos + (d.side === 'left' ? dx : -dx));
    setPos((p) => (p[d.side] === next ? p : { ...p, [d.side]: next }));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.moved) {
      justDragged.current = true; // swallow the click that follows a drag
      setTimeout(() => { justDragged.current = false; }, 0);
      setPos((p) => { try { localStorage.setItem(POS_KEY, JSON.stringify(p)); } catch { /* storage full or blocked */ } return p; });
    }
  };

  const tell = (side: Side) => {
    const [setup, punchline] = nextJoke();
    clearTimers();
    setBubble((b) => ({ side, setup, punchline, revealed: false, n: (b?.n || 0) + 1 }));
    later(() => setBubble((b) => b && { ...b, revealed: true }), PUNCHLINE_MS);
    later(() => setBubble(null), PUNCHLINE_MS + BUBBLE_MS);
  };

  // Clicking the bubble shows the punchline straight away, then closes it.
  const onBubbleClick = () => {
    if (bubble && !bubble.revealed) {
      clearTimers();
      setBubble({ ...bubble, revealed: true });
      later(() => setBubble(null), BUBBLE_MS);
    } else {
      clearTimers();
      setBubble(null);
    }
  };

  const tree = (side: Side) => {
    const talking = bubble?.side === side;
    return (
      <button
        type="button"
        onClick={() => {
          if (justDragged.current) { justDragged.current = false; return; }
          tell(side);
        }}
        onPointerDown={onPointerDown(side)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDragStart={(e) => e.preventDefault()}
        title="Click me for a dad joke! Drag me sideways to move me."
        aria-label="Tell me a dad joke"
        className={`fixed bottom-0 z-30 cursor-pointer select-none border-0 bg-transparent p-0 transition-transform hover:scale-105 active:scale-95 ${side === 'left' ? 'origin-bottom-left' : 'origin-bottom-right'}`}
        style={{ [side]: pos[side], touchAction: 'pan-y' }}
      >
        {!talking && (
          <span className="xtree-label pointer-events-none absolute left-1/2 whitespace-nowrap rounded-full bg-red-600 px-2.5 py-1 text-[11.5px] font-semibold text-white shadow-md ring-2 ring-white"
            style={{ bottom: TREE_H + 4 }}>
            Click me! 😄
          </span>
        )}
        <TreeSvg mirror={side === 'right'} />
      </button>
    );
  };

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {tree('left')}
      {tree('right')}
      {bubble && (
        <SpeechBubble key={`j${bubble.n}`} side={bubble.side} offset={pos[bubble.side]} onClick={onBubbleClick}>
          <p className="font-medium">{bubble.setup}</p>
          {bubble.revealed ? (
            <p key="p" className="xtree-punch mt-1.5 text-[14px] font-bold text-green-700">{bubble.punchline}</p>
          ) : (
            <p className="mt-1.5 flex items-center gap-1 text-gray-400" aria-label="Thinking">
              <span className="xtree-dot">●</span><span className="xtree-dot" style={{ animationDelay: '0.2s' }}>●</span><span className="xtree-dot" style={{ animationDelay: '0.4s' }}>●</span>
            </p>
          )}
        </SpeechBubble>
      )}
    </>
  );
}
