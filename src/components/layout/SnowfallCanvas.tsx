'use client';

import { useEffect, useRef } from 'react';
import { useFestive } from '@/lib/festive';

// Fixed, full-viewport snowfall over every route (mounted once in the root
// layout). pointer-events: none, so it never blocks a click or a drag.
//
// Flakes are pre-rendered sprites (a soft dot or a six-armed crystal) with a
// faint slate edge, so they stay visible on this app's mostly-white pages,
// where plain white dots disappear. Three depth layers fall at different
// speeds and sizes, a slow wind with occasional gusts pushes them sideways,
// and flakes drift away from the cursor. The loop pauses on a hidden tab, and
// nothing mounts at all under prefers-reduced-motion.
type Flake = {
  x: number; y: number; vx: number; vy: number;
  size: number; layer: number; sprite: number;
  rot: number; spin: number; sway: number; phase: number; alpha: number;
};

function makeDotSprite(px: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const g = c.getContext('2d')!;
  const r = px / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.55, 'rgba(241,245,249,0.95)');
  grad.addColorStop(0.8, 'rgba(148,163,184,0.45)');
  grad.addColorStop(1, 'rgba(148,163,184,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, px, px);
  return c;
}

function makeCrystalSprite(px: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const g = c.getContext('2d')!;
  const r = px / 2;
  g.translate(r, r);
  const arm = r * 0.78;
  const drawArms = (stroke: string, width: number) => {
    g.strokeStyle = stroke;
    g.lineWidth = width;
    g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      g.save();
      g.rotate((Math.PI / 3) * i);
      g.beginPath();
      g.moveTo(0, 0); g.lineTo(0, -arm);
      g.moveTo(0, -arm * 0.55); g.lineTo(-arm * 0.22, -arm * 0.75);
      g.moveTo(0, -arm * 0.55); g.lineTo(arm * 0.22, -arm * 0.75);
      g.moveTo(0, -arm * 0.3); g.lineTo(-arm * 0.15, -arm * 0.42);
      g.moveTo(0, -arm * 0.3); g.lineTo(arm * 0.15, -arm * 0.42);
      g.stroke();
      g.restore();
    }
  };
  drawArms('rgba(100,116,139,0.45)', Math.max(2.4, px / 9));
  drawArms('rgba(255,255,255,0.98)', Math.max(1.2, px / 18));
  return c;
}

export default function SnowfallCanvas() {
  const on = useFestive();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!on) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const sprites = [makeDotSprite(32), makeCrystalSprite(64)];
    let width = 0, height = 0, dpr = 1;
    let flakes: Flake[] = [];
    let rafId = 0;
    let running = true;
    let last = performance.now();
    const pointer = { x: -9999, y: -9999 };

    const spawn = (atTop: boolean): Flake => {
      const layer = Math.random() < 0.5 ? 0 : Math.random() < 0.7 ? 1 : 2;
      const crystal = layer === 2 || (layer === 1 && Math.random() < 0.35);
      const size = layer === 0 ? 2.5 + Math.random() * 2 : layer === 1 ? 4.5 + Math.random() * 3 : 9 + Math.random() * 7;
      return {
        x: Math.random() * width,
        y: atTop ? -size - Math.random() * 40 : Math.random() * height,
        vx: 0,
        vy: (layer === 0 ? 18 : layer === 1 ? 32 : 48) + Math.random() * 18,
        size,
        layer,
        sprite: crystal ? 1 : 0,
        rot: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * (crystal ? 1.2 : 0),
        sway: 8 + Math.random() * 18,
        phase: Math.random() * Math.PI * 2,
        alpha: layer === 0 ? 0.55 : layer === 1 ? 0.8 : 0.9,
      };
    };

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const target = Math.min(120, Math.max(40, Math.round((width * height) / 17000)));
      while (flakes.length < target) flakes.push(spawn(false));
      flakes.length = target;
    };

    const draw = (now: number) => {
      if (!running) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      const gust = Math.max(0, Math.sin(t * 0.23)) ** 6 * 45;
      const wind = Math.sin(t * 0.11) * 14 + gust;

      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const depth = 0.5 + f.layer * 0.35;

        const dx = f.x - pointer.x;
        const dy = f.y - pointer.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 110 * 110 && d2 > 0.01) {
          const d = Math.sqrt(d2);
          const push = (1 - d / 110) * 260 * dt;
          f.vx += (dx / d) * push;
          f.y += (dy / d) * push * 0.4;
        }
        f.vx *= 0.94;

        f.x += (wind * depth + f.vx + Math.sin(t * 0.8 + f.phase) * f.sway * 0.5) * dt;
        f.y += f.vy * dt;
        f.rot += f.spin * dt;

        if (f.y > height + f.size) flakes[i] = spawn(true);
        else if (f.x > width + f.size) f.x = -f.size;
        else if (f.x < -f.size) f.x = width + f.size;

        ctx.globalAlpha = f.alpha;
        const s = f.size;
        if (f.sprite === 1) {
          ctx.save();
          ctx.translate(f.x, f.y);
          ctx.rotate(f.rot);
          ctx.drawImage(sprites[1], -s / 2, -s / 2, s, s);
          ctx.restore();
        } else {
          ctx.drawImage(sprites[0], f.x - s / 2, f.y - s / 2, s, s);
        }
      }
      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(draw);
    };

    const onMove = (e: PointerEvent) => { pointer.x = e.clientX; pointer.y = e.clientY; };
    const onLeave = () => { pointer.x = -9999; pointer.y = -9999; };
    const onVisibility = () => {
      if (document.hidden) { running = false; cancelAnimationFrame(rafId); }
      else if (!running) { running = true; last = performance.now(); rafId = requestAnimationFrame(draw); }
    };

    resize();
    rafId = requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      running = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [on]);

  if (!on) return null;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[9999]"
    />
  );
}
