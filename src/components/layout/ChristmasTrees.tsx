'use client';

// A decorated Christmas tree standing in each bottom corner of the screen
// during the festive season: a glowing star, tinsel, twinkling ornaments and
// presents underneath. Click a tree and it tells a dad joke in a speech
// bubble -- setup first, punchline a beat later -- a different one each
// click, not repeating until all have been told. Until someone has clicked
// once, a tree wiggles now and then with a "click me" hint. Follows the same season and profile-menu switch as the lights, snow
// and Santa (lib/festive).
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
@keyframes xtree-wiggle { 0%, 100% { transform: rotate(0); } 15% { transform: rotate(-5deg); } 30% { transform: rotate(4deg); } 45% { transform: rotate(-3deg); } 60% { transform: rotate(2deg); } 75% { transform: rotate(-1deg); } }
.xtree-wiggle { animation: xtree-wiggle 0.9s ease-in-out 3; transform-origin: 50% 100%; }
@keyframes xtree-dot { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
.xtree-dot { animation: xtree-dot 0.9s ease-in-out infinite; font-size: 9px; }
@keyframes xtree-punch { from { opacity: 0; transform: scale(0.85); } 60% { transform: scale(1.06); } to { opacity: 1; transform: none; } }
.xtree-punch { animation: xtree-punch 0.35s ease-out both; transform-origin: left center; }
@media (prefers-reduced-motion: reduce) { .xtree-light, .xtree-star, .xtree-bubble, .xtree-wiggle, .xtree-dot, .xtree-punch { animation: none; } }
`;

const LIGHTS: [number, number, string][] = [
  [52, 36, '#ef4444'], [44, 50, '#3b82f6'], [60, 52, '#facc15'],
  [36, 68, '#22d3ee'], [52, 66, '#ec4899'], [68, 70, '#f97316'],
  [30, 88, '#facc15'], [46, 86, '#ef4444'], [62, 90, '#8b5cf6'], [76, 88, '#3b82f6'],
  [24, 108, '#ec4899'], [40, 106, '#22d3ee'], [56, 110, '#facc15'], [72, 106, '#ef4444'], [84, 110, '#22c55e'],
];

function TreeSvg({ mirror }: { mirror?: boolean }) {
  return (
    <svg viewBox="0 0 104 150" width={TREE_W} height={TREE_H} aria-hidden="true"
      style={{ transform: mirror ? 'scaleX(-1)' : undefined, overflow: 'visible' }}>
      {/* snow under the tree */}
      <ellipse cx="52" cy="144" rx="50" ry="6" fill="#ffffff" stroke="#e2e8f0" />
      {/* trunk */}
      <rect x="46" y="118" width="12" height="18" rx="2" fill="#7c4a1e" />
      {/* tiers, back to front */}
      <polygon points="52,18 80,58 24,58" fill="#166534" />
      <polygon points="52,34 88,80 16,80" fill="#15803d" />
      <polygon points="52,54 96,104 8,104" fill="#166534" />
      <polygon points="52,74 102,124 2,124" fill="#15803d" />
      {/* tinsel swags */}
      <path d="M30 56 Q52 66 76 54" stroke="#fde68a" strokeWidth="2" fill="none" />
      <path d="M22 78 Q52 92 84 76" stroke="#fde68a" strokeWidth="2" fill="none" />
      <path d="M14 102 Q52 118 92 100" stroke="#fde68a" strokeWidth="2" fill="none" />
      {/* twinkling ornaments, on staggered timers */}
      {LIGHTS.map(([x, y, c], i) => (
        <circle key={i} className="xtree-light" cx={x} cy={y} r="3.2" fill={c}
          style={{ animationDelay: `${(i * 0.37) % 1.6}s`, filter: `drop-shadow(0 0 2px ${c})` }} />
      ))}
      {/* star */}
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

// Told in two beats: the setup first, the punchline a moment later.
const JOKES: [string, string][] = [
  ['Why are Christmas trees so bad at knitting?', 'They keep dropping their needles.'],
  ['Why are Christmas trees so fond of the past?', 'Because the present’s beneath them.'],
  ['How much did Santa pay for his sleigh?', 'Nothing. It was on the house.'],
  ['What do you call Santa when he takes a break?', 'Santa Pause.'],
  ['Why does Santa go down the chimney?', 'Because it soots him.'],
  ['How does Darth Vader know what Luke got for Christmas?', 'He felt his presents.'],
  ['What did Adam say the day before Christmas?', '“It’s Christmas, Eve.”'],
  ['What do you call a snowman with a six-pack?', 'An abdominal snowman.'],
  ['Why did the gingerbread man go to the doctor?', 'He was feeling crummy.'],
  ['Who delivers presents to baby sharks?', 'Santa Jaws.'],
  ['What do you call an obnoxious reindeer?', 'Rude-olph.'],
  ['What did the beaver say to the Christmas tree?', '“Nice gnawing you.”'],
  ['What do elves learn in school?', 'The elf-abet.'],
  ['Why did Santa’s migration take so long?', 'He kept checking the list twice.'],
  ['A SQL query walks into a bar, goes up to two tables and asks…', '“Can I join you?”'],
  ['Why did the developer go broke?', 'He used up all his cache.'],
  ['How many programmers does it take to change a light bulb?', 'None. That’s a hardware problem.'],
  ['Why was the computer cold?', 'It left its Windows open.'],
  ['Why did the ticket go to therapy?', 'Too many unresolved issues.'],
  ['My manager told me to have a good day…', 'So I went home.'],
  ['I told my wife she should embrace her mistakes…', 'She hugged me.'],
  ['I’m worried about the calendar…', 'Its days are numbered.'],
  ['Why do dads take an extra pair of socks when they play golf?', 'In case they get a hole in one.'],
  ['What do you call a fish wearing a bow tie?', 'Sofishticated.'],
  ['I don’t trust stairs…', 'They’re always up to something.'],
  ['What did the ocean say to the beach?', 'Nothing. It just waved.'],
  ['Why did the claustrophobic astronaut quit?', 'He just needed a little space.'],
  ['I’m reading a book about anti-gravity…', 'It’s impossible to put down.'],
  ['What do you call a fake noodle?', 'An impasta.'],
  ['Why did the scarecrow win an award?', 'He was outstanding in his field.'],
];
const PUNCHLINE_MS = 1800;  // pause before the punchline
const BUBBLE_MS = 9000;     // how long the punchline stays up
// Until someone has clicked a tree once (remembered in this browser), a tree
// wiggles now and then with a "click me" hint so people know it does something.
const SEEN_KEY = 'xtree_joke_seen';
const HINT_FIRST_MS = 4000;
const HINT_EVERY_MS = 40000;
const HINT_SHOW_MS = 6000;
const HINTS = ['Psst… click me for a dad joke! 🎄', 'Want to hear a joke? Click me! 😄', 'I know a good one… click me! 🎅'];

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
type Hint = { side: Side; text: string; n: number };

function SpeechBubble({ side, onClick, children }: { side: Side; onClick: () => void; children: ReactNode }) {
  return (
    <div
      role="status"
      onClick={onClick}
      className={`xtree-bubble fixed z-50 max-w-[270px] cursor-pointer rounded-2xl bg-white px-3.5 py-2.5 text-[13px] leading-snug text-gray-800 shadow-lg ring-1 ring-green-200 ${side === 'left' ? 'left-3 origin-bottom-left' : 'right-3 origin-bottom-right'}`}
      style={{ bottom: TREE_H + 8 }}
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
  const [hint, setHint] = useState<Hint | null>(null);
  const [seen, setSeen] = useState(true); // decided after mount
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (fn: () => void, ms: number) => { timers.current.push(setTimeout(fn, ms)); };
  const clearTimers = () => { timers.current.forEach(clearTimeout); timers.current = []; };

  useEffect(() => {
    try { setSeen(localStorage.getItem(SEEN_KEY) === '1'); } catch { setSeen(false); }
    return clearTimers;
  }, []);

  // The "click me" hint, alternating trees, until the first click.
  useEffect(() => {
    if (!festive || seen) return;
    let n = 0;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const show = () => {
      n += 1;
      setHint({ side: n % 2 ? 'right' : 'left', text: HINTS[(n - 1) % HINTS.length], n });
      hideTimer = setTimeout(() => setHint(null), HINT_SHOW_MS);
    };
    const first = setTimeout(show, HINT_FIRST_MS);
    const every = setInterval(show, HINT_EVERY_MS);
    return () => { clearTimeout(first); clearInterval(every); if (hideTimer) clearTimeout(hideTimer); setHint(null); };
  }, [festive, seen]);

  if (!festive) return null;

  const tell = (side: Side) => {
    if (!seen) { setSeen(true); try { localStorage.setItem(SEEN_KEY, '1'); } catch {} }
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
    const wiggling = hint?.side === side && !bubble;
    return (
      <button
        type="button"
        onClick={() => tell(side)}
        title="Click me for a dad joke!"
        aria-label="Tell me a dad joke"
        className={`fixed bottom-0 z-30 cursor-pointer select-none border-0 bg-transparent p-0 transition-transform hover:scale-105 active:scale-95 ${side === 'left' ? 'left-1 origin-bottom-left' : 'right-1 origin-bottom-right'}`}
      >
        <div key={wiggling ? `w${hint?.n}` : 'still'} className={wiggling ? 'xtree-wiggle' : undefined}>
          <TreeSvg mirror={side === 'right'} />
        </div>
      </button>
    );
  };

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {tree('left')}
      {tree('right')}
      {bubble ? (
        <SpeechBubble key={`j${bubble.n}`} side={bubble.side} onClick={onBubbleClick}>
          <p className="font-medium">{bubble.setup}</p>
          {bubble.revealed ? (
            <p key="p" className="xtree-punch mt-1.5 text-[14px] font-bold text-green-700">{bubble.punchline} <span className="whitespace-nowrap">🥁 ba-dum-tss</span></p>
          ) : (
            <p className="mt-1.5 flex items-center gap-1 text-gray-400" aria-label="Thinking">
              <span className="xtree-dot">●</span><span className="xtree-dot" style={{ animationDelay: '0.2s' }}>●</span><span className="xtree-dot" style={{ animationDelay: '0.4s' }}>●</span>
            </p>
          )}
        </SpeechBubble>
      ) : hint && (
        <SpeechBubble key={`h${hint.n}`} side={hint.side} onClick={() => tell(hint.side)}>
          <p className="font-semibold text-green-800">{hint.text}</p>
        </SpeechBubble>
      )}
    </>
  );
}
