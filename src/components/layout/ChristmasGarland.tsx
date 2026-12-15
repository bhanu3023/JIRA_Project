'use client';

import { useEffect, useRef } from 'react';
import { useFestive } from '@/lib/festive';

// A pine garland draped in swags across the top of every page: gold bows at
// each hanging point, warm fairy lights woven through it, and glass baubles
// hanging on threads at different lengths, over a starry indigo sky.
//
// The pine needles and bows never move, so they're drawn once per resize to
// an offscreen canvas; each frame just copies that and draws the parts that
// do move (twinkling stars and fairy lights, gently swinging baubles).
export const GARLAND_HEIGHT = 50;

const SWAG_W = 270;
const ANCHOR_Y = 6;
const SAG = 13;
const NEEDLE_GREENS = ['#0f3d1c', '#14532d', '#1b5e20', '#2e7d32', '#388e3c', '#43a047'];
const BAUBLE_COLORS = ['#c1121f', '#d4a017', '#1b7f3b', '#c1121f', '#d4a017', '#e63946'];

type Star = { x: number; y: number; r: number; phase: number; speed: number; sparkle: boolean };
type Light = { x: number; y: number; phase: number; speed: number };
type Bauble = { x: number; y: number; len: number; r: number; color: string; phase: number; speed: number; amp: number };

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shade([r, g, b]: [number, number, number], k: number) {
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k)));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

// Garland centre line: a parabola between anchors at x = s*SWAG_W.
function wireAt(x: number) {
  const u = ((x % SWAG_W) + SWAG_W) % SWAG_W / SWAG_W;
  return ANCHOR_Y + 4 * SAG * u * (1 - u);
}

function drawBow(g: CanvasRenderingContext2D, x: number, y: number) {
  const gold = g.createLinearGradient(x - 10, y - 6, x + 10, y + 12);
  gold.addColorStop(0, '#fff1b8');
  gold.addColorStop(0.45, '#e2b13c');
  gold.addColorStop(1, '#9a6b12');
  g.fillStyle = gold;
  g.strokeStyle = 'rgba(90,60,10,0.55)';
  g.lineWidth = 0.6;
  // tails
  for (const dir of [-1, 1]) {
    g.beginPath();
    g.moveTo(x, y + 1);
    g.lineTo(x + dir * 5, y + 15);
    g.lineTo(x + dir * 2.2, y + 13.5);
    g.lineTo(x + dir * 0.6, y + 16);
    g.lineTo(x + dir * 1.2, y + 2);
    g.closePath();
    g.fill();
    g.stroke();
  }
  // loops
  for (const dir of [-1, 1]) {
    g.beginPath();
    g.ellipse(x + dir * 5.2, y - 1, 5.4, 3.4, dir * -0.35, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.beginPath();
    g.ellipse(x + dir * 5.2, y - 1, 2.2, 1.1, dir * -0.35, 0, Math.PI * 2);
    g.fillStyle = 'rgba(120,80,10,0.55)';
    g.fill();
    g.fillStyle = gold;
  }
  // knot
  g.beginPath();
  g.arc(x, y, 2.4, 0, Math.PI * 2);
  g.fill();
  g.stroke();
}

export default function ChristmasGarland() {
  const on = useFestive();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!on) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const H = GARLAND_HEIGHT;
    let width = 0;
    let dpr = 1;
    let backdrop: HTMLCanvasElement | null = null;
    let stars: Star[] = [];
    let lights: Light[] = [];
    let baubles: Bauble[] = [];
    let rafId = 0;
    let running = true;

    const build = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Static layer: sky, pine needles, bows.
      backdrop = document.createElement('canvas');
      backdrop.width = canvas.width;
      backdrop.height = canvas.height;
      const g = backdrop.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);

      const sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#0c0830');
      sky.addColorStop(1, '#1d1468');
      g.fillStyle = sky;
      g.fillRect(0, 0, width, H);

      // Needles: dark core first, lighter tips on top, for depth.
      g.lineCap = 'round';
      for (let pass = 0; pass < NEEDLE_GREENS.length; pass++) {
        g.strokeStyle = NEEDLE_GREENS[pass];
        g.lineWidth = pass < 2 ? 1.4 : 1;
        g.beginPath();
        const spread = 7 - pass * 0.6;
        for (let x = -10; x < width + 10; x += 1.6) {
          const cy = wireAt(x);
          for (let k = 0; k < 2; k++) {
            const ang = Math.random() * Math.PI * 2;
            const len = 3 + Math.random() * spread;
            const ox = x + (Math.random() - 0.5) * 3;
            const oy = cy + (Math.random() - 0.5) * 4;
            g.moveTo(ox, oy);
            g.lineTo(ox + Math.cos(ang) * len, oy + Math.sin(ang) * len * 0.8);
          }
        }
        g.stroke();
      }

      for (let x = 0; x <= width + SWAG_W; x += SWAG_W) drawBow(g, x, ANCHOR_Y + 1);

      // Animated pieces.
      stars = Array.from({ length: Math.round(width / 14) }, () => ({
        x: Math.random() * width,
        y: 2 + Math.random() * (H - 4),
        r: 0.35 + Math.random() * 0.9,
        phase: Math.random() * Math.PI * 2,
        speed: 0.4 + Math.random() * 1.4,
        sparkle: Math.random() < 0.06,
      }));

      lights = [];
      for (let x = 8; x < width; x += 17 + Math.random() * 10) {
        lights.push({
          x,
          y: wireAt(x) + (Math.random() - 0.5) * 6,
          phase: Math.random() * Math.PI * 2,
          speed: 1 + Math.random() * 2.2,
        });
      }

      baubles = [];
      let ci = 0;
      for (let s = 0; s * SWAG_W < width + SWAG_W; s++) {
        const spots = [0.24, 0.38, 0.5, 0.62, 0.78];
        for (const u of spots) {
          if (Math.random() < 0.25) continue;
          const x = s * SWAG_W + u * SWAG_W + (Math.random() - 0.5) * 10;
          baubles.push({
            x,
            y: wireAt(x) + 3,
            len: 5 + Math.random() * 12,
            r: 3.6 + Math.random() * 2.2,
            color: BAUBLE_COLORS[ci++ % BAUBLE_COLORS.length],
            phase: Math.random() * Math.PI * 2,
            speed: 0.9 + Math.random() * 0.8,
            amp: 0.06 + Math.random() * 0.08,
          });
        }
      }
    };

    const draw = (time: number) => {
      const t = time / 1000;
      if (backdrop) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(backdrop, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      for (const s of stars) {
        const tw = reduceMotion ? 0.7 : 0.5 + 0.5 * Math.sin(t * s.speed + s.phase);
        const a = 0.2 + 0.7 * tw;
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
        if (s.sparkle && tw > 0.6) {
          const L = 3.5 * tw;
          ctx.strokeStyle = `rgba(255,255,255,${0.5 * tw})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(s.x - L, s.y); ctx.lineTo(s.x + L, s.y);
          ctx.moveTo(s.x, s.y - L); ctx.lineTo(s.x, s.y + L);
          ctx.stroke();
        }
      }

      for (const b of baubles) {
        const swing = reduceMotion ? 0 : Math.sin(t * b.speed + b.phase) * b.amp;
        const bx = b.x + Math.sin(swing) * (b.len + b.r);
        const by = b.y + Math.cos(swing) * (b.len + b.r);
        const [r, g, bl] = rgb(b.color);

        ctx.strokeStyle = 'rgba(226,177,60,0.8)';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x + Math.sin(swing) * b.len, b.y + Math.cos(swing) * b.len);
        ctx.stroke();

        const halo = ctx.createRadialGradient(bx, by, 0, bx, by, b.r * 2.4);
        halo.addColorStop(0, `rgba(${r},${g},${bl},0.28)`);
        halo.addColorStop(1, `rgba(${r},${g},${bl},0)`);
        ctx.fillStyle = halo;
        ctx.fillRect(bx - b.r * 2.4, by - b.r * 2.4, b.r * 4.8, b.r * 4.8);

        const body = ctx.createRadialGradient(bx - b.r * 0.4, by - b.r * 0.45, b.r * 0.1, bx, by, b.r);
        body.addColorStop(0, shade([r, g, bl], 0.55));
        body.addColorStop(0.45, b.color);
        body.addColorStop(1, shade([r, g, bl], -0.55));
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(bx, by, b.r, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#d9b44a';
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(-swing);
        ctx.fillRect(-1.3, -b.r - 1.6, 2.6, 2);
        ctx.restore();

        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(bx - b.r * 0.38, by - b.r * 0.42, b.r * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const l of lights) {
        const k = reduceMotion ? 0.85 : 0.55 + 0.45 * Math.sin(t * l.speed + l.phase);
        const glow = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, 6);
        glow.addColorStop(0, `rgba(255,240,190,${0.75 * k})`);
        glow.addColorStop(1, 'rgba(255,240,190,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(l.x - 6, l.y - 6, 12, 12);
        ctx.fillStyle = `rgba(255,252,235,${0.6 + 0.4 * k})`;
        ctx.beginPath();
        ctx.arc(l.x, l.y, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }

      if (running && !reduceMotion) rafId = requestAnimationFrame(draw);
    };

    build();
    rafId = requestAnimationFrame(draw);

    const onResize = () => { build(); if (reduceMotion) requestAnimationFrame(draw); };
    const onVisibility = () => {
      if (document.hidden) { running = false; cancelAnimationFrame(rafId); }
      else if (!running) { running = true; rafId = requestAnimationFrame(draw); }
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      running = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [on]);

  if (!on) return null;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="block w-full flex-shrink-0"
      style={{ height: GARLAND_HEIGHT, background: '#130d48' }}
    />
  );
}
