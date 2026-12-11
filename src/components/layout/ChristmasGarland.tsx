'use client';

import { useMemo } from 'react';

// A woven tinsel strand with real, individually-twinkling ornament bulbs
// across the top of the app for December. The strand texture is a tiled
// CSS/SVG background (cheap, crisp at any width); the bulbs are real DOM
// nodes rather than baked into that same image specifically so each one can
// twinkle on its own staggered timer (see globals.css's christmas-twinkle
// keyframes) instead of the whole strip pulsing in lockstep, which read as
// flat/mechanical in an earlier version. Mounted once in RootLayoutClient
// (not here) so it shows on every page, login included.
const COLORS = ['#3b5fe0', '#1fa05a', '#e8b23a', '#8b5cf6', '#e0283e', '#3b5fe0', '#e0283e', '#3b5fe0', '#1fa05a', '#e0283e', '#8b5cf6', '#3b5fe0'];
const SEG_W = 34;
const BAND_H = 9;
const BULB_D = 12;
// Enough bulbs to cover very wide desktop monitors; the container clips
// anything past its actual width, so this is just a safe upper bound, not a
// per-viewport calculation.
const BULB_COUNT = 90;

// Fine diagonal cross-hatch, tiled horizontally only -- simulates a fluffy
// woven tinsel texture rather than a flat line of solid green.
const WEAVE_TILE = 4.5;
const WEAVE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${WEAVE_TILE}" height="${WEAVE_TILE}" viewBox="0 0 ${WEAVE_TILE} ${WEAVE_TILE}">
<rect width="${WEAVE_TILE}" height="${WEAVE_TILE}" fill="#1f6b3c" />
<g transform="rotate(45 ${WEAVE_TILE / 2} ${WEAVE_TILE / 2})">
<line x1="${WEAVE_TILE / 2}" y1="-4.5" x2="${WEAVE_TILE / 2}" y2="9" stroke="#2f8a4f" stroke-width="1.6" />
</g>
</svg>`;
const WEAVE_BG = `url("data:image/svg+xml,${encodeURIComponent(WEAVE_SVG)}")`;

export default function ChristmasGarland() {
  // Deterministic (seeded by index, not Math.random on every render) so
  // server and client markup match -- a real Math.random() here would
  // trigger a hydration mismatch on every load.
  const bulbs = useMemo(
    () => Array.from({ length: BULB_COUNT }, (_, i) => ({
      color: COLORS[i % COLORS.length],
      delayMs: (i * 223) % 2600,
    })),
    []
  );

  return (
    <div
      className="relative h-7 w-full flex-shrink-0 overflow-hidden bg-[#f7f3ea] dark:bg-slate-800"
      aria-hidden="true"
    >
      <div
        className="absolute inset-x-0 top-0"
        style={{ height: BAND_H, backgroundImage: WEAVE_BG, backgroundRepeat: 'repeat' }}
      />
      <div className="absolute inset-x-0 flex" style={{ top: BAND_H - 3 }}>
        {bulbs.map((b, i) => (
          <div key={i} className="flex items-start justify-center" style={{ width: SEG_W, flexShrink: 0 }}>
            <span
              className="christmas-twinkle block rounded-full"
              style={{
                width: BULB_D,
                height: BULB_D,
                backgroundColor: b.color,
                boxShadow: `0 0 5px ${b.color}`,
                animationDelay: `${b.delayMs}ms`,
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
