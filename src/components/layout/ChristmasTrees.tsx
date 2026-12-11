'use client';

// A decorated Christmas tree standing in each bottom corner of the screen
// during the festive season: a glowing star, tinsel, twinkling ornaments and
// presents underneath. Purely decorative -- clicks pass straight through to
// the page. Follows the same season and profile-menu switch as the lights,
// snow and Santa (lib/festive). Santa's sleigh turns around at the trees
// (TREE_W is shared with ChristmasSanta).
import { useFestive } from '@/lib/festive';

export const TREE_W = 104;
const TREE_H = 150;

const CSS = `
.xtree-light { animation: xtree-twinkle 1.6s ease-in-out infinite; }
.xtree-star  { animation: xtree-glow 2.4s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
@keyframes xtree-twinkle { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@keyframes xtree-glow { 0%, 100% { transform: scale(1); filter: drop-shadow(0 0 2px #fde68a); } 50% { transform: scale(1.12); filter: drop-shadow(0 0 7px #facc15); } }
@media (prefers-reduced-motion: reduce) { .xtree-light, .xtree-star { animation: none; } }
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

export default function ChristmasTrees() {
  const festive = useFestive();
  if (!festive) return null;
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="pointer-events-none fixed bottom-0 left-1 z-30 select-none"><TreeSvg /></div>
      <div className="pointer-events-none fixed bottom-0 right-1 z-30 select-none"><TreeSvg mirror /></div>
    </>
  );
}
