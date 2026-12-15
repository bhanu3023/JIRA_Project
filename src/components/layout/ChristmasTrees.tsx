'use client';

// A decorated Christmas tree standing in each bottom corner of the screen
// during the festive season: a glowing star, tinsel, twinkling ornaments and
// presents underneath. Click a tree and it tells a dad joke in a speech
// bubble -- a different one each click, not repeating until all have been
// told. Follows the same season and profile-menu switch as the lights, snow
// and Santa (lib/festive).
import { useEffect, useRef, useState } from 'react';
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
@media (prefers-reduced-motion: reduce) { .xtree-light, .xtree-star, .xtree-bubble { animation: none; } }
`;

const JOKES = [
  'What do you call an elf who sings? A wrapper.',
  'Why did the Christmas tree go to the barber? It needed to be trimmed.',
  'What do snowmen eat for breakfast? Frosted Flakes.',
  'Why is Santa so good at karate? He has a black belt.',
  'What do you call Santa’s helpers? Subordinate clauses.',
  'How does a snowman get around? He rides an icicle.',
  'Why was the snowman looking through the carrots? He was picking his nose.',
  'What do reindeer hang on their trees? Horn-aments.',
  'What did one Christmas tree say to the other? Lighten up!',
  'Why don’t Christmas trees knit? They always drop their needles.',
  'What do you get if you cross a snowman with a vampire? Frostbite.',
  'Why did Santa’s helper see the doctor? Low elf-esteem.',
  'What’s every elf’s favourite music? Wrap.',
  'What do you call a broke Santa? Saint Nickel-less.',
  'Why did the turkey join the band? It had the drumsticks.',
  'How do you know Santa is good at maths? He’s always counting his elves.',
  'What do you call a reindeer with no eyes? No idea.',
  'What did the stamp say to the Christmas card? Stick with me and we’ll go places.',
  'What do you call a cat on the beach at Christmas? Sandy Claws.',
  'Where do snowmen keep their money? In a snow bank.',
  'I only know 25 letters of the alphabet. I don’t know Y.',
  'I’m reading a book about anti-gravity. It’s impossible to put down.',
  'Why don’t skeletons fight each other? They don’t have the guts.',
  'I used to hate facial hair, but then it grew on me.',
  'Why did the scarecrow win an award? He was outstanding in his field.',
  'What do you call a fake noodle? An impasta.',
  'Why couldn’t the bicycle stand up? It was two tired.',
  'I would tell you a UDP joke, but you might not get it.',
  'Why do programmers prefer dark mode? Because light attracts bugs.',
  'Why did the ticket go to therapy? It had too many unresolved issues.',
];
const BUBBLE_MS = 7000;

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

type Bubble = { side: 'left' | 'right'; text: string; n: number };

export default function ChristmasTrees() {
  const festive = useFestive();
  const nextJoke = useJokeDeck();
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  if (!festive) return null;

  const tell = (side: 'left' | 'right') => {
    const text = nextJoke();
    setBubble((b) => ({ side, text, n: (b?.n || 0) + 1 }));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setBubble(null), BUBBLE_MS);
  };

  const tree = (side: 'left' | 'right') => (
    <button
      type="button"
      onClick={() => tell(side)}
      title="Click me for a dad joke"
      aria-label="Tell me a dad joke"
      className={`fixed bottom-0 z-30 cursor-pointer select-none border-0 bg-transparent p-0 transition-transform hover:scale-105 active:scale-95 ${side === 'left' ? 'left-1 origin-bottom-left' : 'right-1 origin-bottom-right'}`}
    >
      <TreeSvg mirror={side === 'right'} />
    </button>
  );

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {tree('left')}
      {tree('right')}
      {bubble && (
        <div
          key={bubble.n}
          role="status"
          onClick={() => setBubble(null)}
          className={`xtree-bubble fixed z-50 max-w-[260px] cursor-pointer rounded-2xl bg-white px-3.5 py-2.5 text-[13px] font-medium leading-snug text-gray-800 shadow-lg ring-1 ring-green-200 ${bubble.side === 'left' ? 'left-3 origin-bottom-left' : 'right-3 origin-bottom-right'}`}
          style={{ bottom: TREE_H + 8 }}
        >
          <span className="mr-1">🎄</span>{bubble.text}
          {/* tail pointing down at the tree */}
          <span className={`absolute -bottom-1.5 h-3 w-3 rotate-45 bg-white ring-1 ring-green-200 [clip-path:polygon(100%_0,100%_100%,0_100%)] ${bubble.side === 'left' ? 'left-10' : 'right-10'}`} />
        </div>
      )}
    </>
  );
}
