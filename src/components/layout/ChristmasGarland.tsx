'use client';

// A thick woven tinsel strand with hanging ornament bulbs across the top of
// the app for December -- pure CSS/SVG (no image asset), so it tiles
// crisply at any screen width and costs nothing to load. Swap COLORS or
// remove the import in Header.tsx once the season's over.
const COLORS = ['#3b5fe0', '#1fa05a', '#e8b23a', '#8b5cf6', '#e0283e', '#3b5fe0', '#e0283e', '#3b5fe0', '#1fa05a', '#e0283e', '#8b5cf6', '#3b5fe0'];
const SEG_W = 34;
const TILE_W = SEG_W * COLORS.length; // 408
const TILE_H = 26;
const BAND_H = 9;

// Dense, fine diagonal cross-hatch over a solid band -- simulates a fluffy
// woven tinsel strand's texture rather than a flat geometric line.
const WEAVE_PATTERN = `
  <pattern id="weave" width="4.5" height="4.5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="4.5" height="4.5" fill="#1f6b3c" />
    <line x1="0" y1="0" x2="0" y2="4.5" stroke="#2f8a4f" stroke-width="1.6" />
    <line x1="2.25" y1="0" x2="2.25" y2="4.5" stroke="#164d2c" stroke-width="1" />
  </pattern>
`;

// Bulbs sit right against the band's bottom edge (slightly overlapping it),
// no visible string/cap -- matches a real garland where the lights are
// woven directly into the strand, not dangling below it.
const BULB_R = 6;
const bulbs = COLORS.map((color, i) => {
  const cx = SEG_W * i + SEG_W / 2;
  const bulbCy = BAND_H + BULB_R - 2;
  return `
    <circle cx="${cx}" cy="${bulbCy}" r="${BULB_R}" fill="${color}" />
    <ellipse cx="${cx - 2}" cy="${bulbCy - 2.2}" rx="1.6" ry="0.9" fill="#ffffff" opacity="0.55" />
  `;
}).join('');

const GARLAND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_W}" height="${TILE_H}" viewBox="0 0 ${TILE_W} ${TILE_H}">
<defs>${WEAVE_PATTERN}</defs>
<rect x="0" y="0" width="${TILE_W}" height="${BAND_H}" fill="url(#weave)" />
${bulbs}
</svg>`;

const GARLAND_BG = `url("data:image/svg+xml,${encodeURIComponent(GARLAND_SVG)}")`;

export default function ChristmasGarland() {
  // Deliberately NOT sticky -- scrolls away with the rest of the page
  // instead of staying pinned, so it doesn't shift where the header (and
  // every other page's own sticky toolbar, several of which assume the
  // header sits at the very top of the viewport) ends up once scrolled.
  return (
    <div
      className="h-7 w-full flex-shrink-0 bg-[#f7f3ea] dark:bg-slate-800"
      style={{ backgroundImage: GARLAND_BG, backgroundRepeat: 'repeat-x', backgroundPosition: 'top', backgroundSize: `${TILE_W}px ${TILE_H}px` }}
      aria-hidden="true"
    />
  );
}
