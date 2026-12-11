'use client';

import { useEffect, useRef } from 'react';
import { useFestive } from '@/lib/festive';

// String lights on a night-sky band across the top of every page. Drawn on a
// canvas each frame: wires hang in swags between anchor points and sway
// gently, bulbs sit along the wire angled to its slope, and each bulb glows
// with its own twinkle timer plus an occasional brightness "chase" that
// sweeps across the whole strand. Glow only reads against a dark ground,
// which is why the band is night-blue rather than the page's light grey.
export const GARLAND_HEIGHT = 34;

const COLORS = ['#ff4d6d', '#ffd166', '#06d6a0', '#4cc9f0', '#c77dff', '#ff9f1c'];
const SWAG_W = 168;
const BULBS_PER_SWAG = 5;
const ANCHOR_Y = 4;
const SAG = 11;

type Bulb = { color: string; phase: number; speed: number; flickerUntil: number };
type Star = { x: number; y: number; r: number; phase: number; speed: number };

function hexToRgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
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
    let width = 0;
    let dpr = 1;
    let bulbs: Bulb[] = [];
    let stars: Star[] = [];
    let rafId = 0;
    let running = true;

    const build = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(GARLAND_HEIGHT * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const swags = Math.ceil(width / SWAG_W) + 1;
      bulbs = Array.from({ length: swags * BULBS_PER_SWAG }, (_, i) => ({
        color: COLORS[i % COLORS.length],
        phase: Math.random() * Math.PI * 2,
        speed: 0.8 + Math.random() * 1.6,
        flickerUntil: 0,
      }));
      stars = Array.from({ length: Math.round(width / 22) }, () => ({
        x: Math.random() * width,
        y: Math.random() * GARLAND_HEIGHT,
        r: 0.4 + Math.random() * 0.8,
        phase: Math.random() * Math.PI * 2,
        speed: 0.5 + Math.random() * 1.5,
      }));
    };

    // Point on a swag (parabola between two anchors) and its slope, so bulbs
    // can hang at the wire's angle.
    const wireAt = (swag: number, u: number, sag: number) => {
      const x = swag * SWAG_W + u * SWAG_W;
      const y = ANCHOR_Y + 4 * sag * u * (1 - u);
      const slope = (4 * sag * (1 - 2 * u)) / SWAG_W;
      return { x, y, angle: Math.atan(slope) };
    };

    const draw = (time: number) => {
      const t = time / 1000;
      ctx.clearRect(0, 0, width, GARLAND_HEIGHT);

      const sky = ctx.createLinearGradient(0, 0, 0, GARLAND_HEIGHT);
      sky.addColorStop(0, '#060a1f');
      sky.addColorStop(1, '#101a45');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, GARLAND_HEIGHT);

      for (const s of stars) {
        const a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      const swags = Math.ceil(width / SWAG_W) + 1;
      const chaseX = ((t * 260) % (width + 600)) - 300;

      for (let s = 0; s < swags; s++) {
        const sag = SAG + (reduceMotion ? 0 : Math.sin(t * 0.9 + s * 0.7) * 1.4);
        ctx.beginPath();
        for (let k = 0; k <= 24; k++) {
          const p = wireAt(s, k / 24, sag);
          if (k === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = '#2b3a2e';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        for (let b = 0; b < BULBS_PER_SWAG; b++) {
          const bulb = bulbs[s * BULBS_PER_SWAG + b];
          if (!bulb) continue;
          const u = (b + 0.5) / BULBS_PER_SWAG;
          const p = wireAt(s, u, sag);

          let intensity = 0.72 + 0.28 * Math.sin(t * bulb.speed + bulb.phase);
          if (!reduceMotion) {
            if (bulb.flickerUntil < t && Math.random() < 0.0015) bulb.flickerUntil = t + 0.18;
            if (bulb.flickerUntil > t) intensity *= 0.35;
            const d = Math.abs(p.x - chaseX);
            if (d < 120) intensity = Math.min(1.25, intensity + 0.5 * (1 - d / 120));
          } else {
            intensity = 1;
          }

          const [r, g, bl] = hexToRgb(bulb.color);
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle * 0.6);

          const glow = ctx.createRadialGradient(0, 9, 0, 0, 9, 13);
          glow.addColorStop(0, `rgba(${r},${g},${bl},${0.55 * intensity})`);
          glow.addColorStop(1, `rgba(${r},${g},${bl},0)`);
          ctx.fillStyle = glow;
          ctx.fillRect(-13, -4, 26, 26);

          ctx.fillStyle = '#3d4a3f';
          ctx.fillRect(-1.6, 0, 3.2, 3.2);

          const body = ctx.createLinearGradient(-3, 0, 3, 0);
          body.addColorStop(0, `rgba(${r},${g},${bl},${Math.min(1, 0.55 + 0.45 * intensity)})`);
          body.addColorStop(0.45, `rgba(255,255,255,${0.35 * intensity})`);
          body.addColorStop(1, `rgba(${r},${g},${bl},${Math.min(1, 0.55 + 0.45 * intensity)})`);
          ctx.fillStyle = body;
          ctx.beginPath();
          ctx.moveTo(-2.6, 3);
          ctx.bezierCurveTo(-4.2, 6, -3.6, 11, 0, 13.5);
          ctx.bezierCurveTo(3.6, 11, 4.2, 6, 2.6, 3);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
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
      style={{ height: GARLAND_HEIGHT, background: '#0b1230' }}
    />
  );
}
