'use client';

// A thin festive garland strip across the top of the app for December --
// pure CSS/SVG (no image asset), so it tiles crisply at any screen width
// and costs nothing to load. Swap COLORS or remove the import in Header.tsx
// once the season's over.
const COLORS = ['#e53e3e', '#4a69e2', '#22a06b', '#f6c343', '#8b5cf6', '#ec4899', '#f97316', '#06b6d4'];
const BULB_X = [20, 60, 100, 140, 180, 220, 260, 300];

const GARLAND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="24" viewBox="0 0 320 24">
<polyline points="0,5 20,17 40,5 60,17 80,5 100,17 120,5 140,17 160,5 180,17 200,5 220,17 240,5 260,17 280,5 300,17 320,5" fill="none" stroke="#2f6b3c" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
${BULB_X.map((x, i) => `<circle cx="${x}" cy="17" r="3.5" fill="${COLORS[i % COLORS.length]}" />`).join('')}
</svg>`;

const GARLAND_BG = `url("data:image/svg+xml,${encodeURIComponent(GARLAND_SVG)}")`;

export default function ChristmasGarland() {
  // Deliberately NOT sticky -- scrolls away with the rest of the page
  // instead of staying pinned, so it doesn't shift where the header (and
  // every other page's own sticky toolbar, several of which assume the
  // header sits at the very top of the viewport) ends up once scrolled.
  return (
    <div
      className="h-6 w-full flex-shrink-0 bg-[#f7f3ea] dark:bg-slate-800"
      style={{ backgroundImage: GARLAND_BG, backgroundRepeat: 'repeat-x', backgroundPosition: 'bottom', backgroundSize: '160px 24px' }}
      aria-hidden="true"
    />
  );
}
