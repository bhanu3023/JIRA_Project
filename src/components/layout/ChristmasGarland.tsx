'use client';

// A thin festive strip across the top of the app for the season: a row of
// little Christmas trees with twinkling ornaments on a snowy edge. Pure SVG
// (no image asset), tiled as a background, so it stays crisp at any width
// and costs nothing to load. It shows only in the festive season
// (see isChristmasSeason) and disappears on its own afterwards.
import { isChristmasSeason } from '@/components/layout/christmas-season';

const ORNAMENTS = ['#e53e3e', '#f6c343', '#4a69e2', '#ec4899', '#f97316', '#06b6d4'];

// One tree, centred on cx. Ornaments twinkle at staggered times.
function tree(cx: number, green: string, offset: number) {
  const balls: [number, number][] = [[-4, 11], [4, 15], [-6, 20], [2, 21], [7, 22]];
  return `
<polygon points="${cx},5 ${cx + 7},13 ${cx - 7},13" fill="${green}" />
<polygon points="${cx},9 ${cx + 10},19 ${cx - 10},19" fill="${green}" />
<polygon points="${cx},14 ${cx + 13},25 ${cx - 13},25" fill="${green}" />
<rect x="${cx - 2}" y="25" width="4" height="3" fill="#7c4a1e" />
<polygon points="${cx},0.5 ${cx + 1.4},3.6 ${cx + 4.6},3.8 ${cx + 2.1},5.8 ${cx + 2.9},9 ${cx},7.2 ${cx - 2.9},9 ${cx - 2.1},5.8 ${cx - 4.6},3.8 ${cx - 1.4},3.6" fill="#f6c343" />
${balls.map(([dx, y], i) => `<circle cx="${cx + dx}" cy="${y}" r="1.6" fill="${ORNAMENTS[(i + offset) % ORNAMENTS.length]}"><animate attributeName="opacity" values="1;0.35;1" dur="1.8s" begin="${((i + offset) * 0.3).toFixed(1)}s" repeatCount="indefinite" /></circle>`).join('')}`;
}

const STRIP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="30" viewBox="0 0 96 30">
${tree(24, '#1f7a3a', 0)}
${tree(72, '#15803d', 3)}
<path d="M0,28 Q12,26 24,28 T48,28 T72,28 T96,28 V30 H0 Z" fill="#ffffff" />
<circle cx="48" cy="8" r="1" fill="#ffffff" /><circle cx="6" cy="14" r="0.8" fill="#ffffff" /><circle cx="90" cy="5" r="0.9" fill="#ffffff" />
</svg>`;

const STRIP_BG = `url("data:image/svg+xml,${encodeURIComponent(STRIP_SVG)}")`;

export default function ChristmasGarland() {
  if (!isChristmasSeason()) return null;
  // Deliberately NOT sticky -- scrolls away with the rest of the page
  // instead of staying pinned, so it doesn't shift where the header (and
  // every other page's own sticky toolbar, several of which assume the
  // header sits at the very top of the viewport) ends up once scrolled.
  return (
    <div
      className="h-[30px] w-full flex-shrink-0 bg-[#f7f3ea] dark:bg-slate-800"
      style={{ backgroundImage: STRIP_BG, backgroundRepeat: 'repeat-x', backgroundPosition: 'bottom', backgroundSize: '96px 30px' }}
      aria-hidden="true"
    />
  );
}
