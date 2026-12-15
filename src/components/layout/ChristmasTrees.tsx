'use client';

// A decorated Christmas tree standing in each bottom corner of the screen
// during the festive season: a glowing star, tinsel, twinkling ornaments and
// presents underneath. Click a tree and it tells a dad joke in a speech
// bubble -- setup first, punchline a beat later -- a different one each
// click, not repeating until all have been told. A "Click me" label sits
// above each tree so people know. Follows the same season and profile-menu
// switch as the lights, snow and Santa (lib/festive).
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
@keyframes xtree-hop { 0%, 100% { transform: translate(-50%, 0); } 50% { transform: translate(-50%, -4px); } }
.xtree-label { animation: xtree-hop 1.4s ease-in-out infinite; }
@keyframes xtree-dot { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
.xtree-dot { animation: xtree-dot 0.9s ease-in-out infinite; font-size: 9px; }
@keyframes xtree-punch { from { opacity: 0; transform: scale(0.85); } 60% { transform: scale(1.06); } to { opacity: 1; transform: none; } }
.xtree-punch { animation: xtree-punch 0.35s ease-out both; transform-origin: left center; }
@media (prefers-reduced-motion: reduce) { .xtree-light, .xtree-star, .xtree-bubble, .xtree-label, .xtree-dot, .xtree-punch { animation: none; } }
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
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (fn: () => void, ms: number) => { timers.current.push(setTimeout(fn, ms)); };
  const clearTimers = () => { timers.current.forEach(clearTimeout); timers.current = []; };

  useEffect(() => clearTimers, []);

  if (!festive) return null;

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
        onClick={() => tell(side)}
        title="Click me for a dad joke!"
        aria-label="Tell me a dad joke"
        className={`fixed bottom-0 z-30 cursor-pointer select-none border-0 bg-transparent p-0 transition-transform hover:scale-105 active:scale-95 ${side === 'left' ? 'left-1 origin-bottom-left' : 'right-1 origin-bottom-right'}`}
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
        <SpeechBubble key={`j${bubble.n}`} side={bubble.side} onClick={onBubbleClick}>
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
