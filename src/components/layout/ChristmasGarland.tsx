'use client';

// A thick woven tinsel strand with hanging ornament bulbs across the top of
// the app for December -- pure CSS/SVG (no image asset), so it tiles
// crisply at any screen width and costs nothing to load. Swap COLORS or
// remove the import in Header.tsx once the season's over.
const COLORS = ['#e0283e', '#3b5fe0', '#1fa05a', '#e8b23a', '#8b5cf6', '#e0283e', '#3b5fe0', '#1fa05a'];
const SEG_W = 60;
const TILE_W = SEG_W * COLORS.length; // 480
const TILE_H = 34;
const BAND_H = 11;

// Dense diagonal cross-hatch over a solid band, simulating a woven tinsel
// strand's texture instead of a flat line.
const WEAVE_PATTERN = `
  <pattern id="weave" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="7" height="7" fill="#1f6b3c" />
    <line x1="0" y1="0" x2="0" y2="7" stroke="#2f8a4f" stroke-width="2.5" />
    <line x1="3.5" y1="0" x2="3.5" y2="7" stroke="#164d2c" stroke-width="1.5" />
  </pattern>
`;

const bulbs = COLORS.map((color, i) => {
  const cx = SEG_W * i + SEG_W / 2;
  const stringTopY = BAND_H;
  const stringBotY = BAND_H + 7;
  const bulbCy = stringBotY + 6;
  return `
    <line x1="${cx}" y1="${stringTopY}" x2="${cx}" y2="${stringBotY}" stroke="#c9a84c" stroke-width="1.5" />
    <rect x="${cx - 2.5}" y="${stringBotY - 1}" width="5" height="3.5" rx="1" fill="#c9a84c" />
    <circle cx="${cx}" cy="${bulbCy}" r="6.5" fill="${color}" />
    <ellipse cx="${cx - 2}" cy="${bulbCy - 2.2}" rx="1.8" ry="1" fill="#ffffff" opacity="0.55" />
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
      className="h-9 w-full flex-shrink-0 bg-[#f7f3ea] dark:bg-slate-800"
      style={{ backgroundImage: GARLAND_BG, backgroundRepeat: 'repeat-x', backgroundPosition: 'top', backgroundSize: `${TILE_W}px ${TILE_H}px` }}
      aria-hidden="true"
    />
  );
}
