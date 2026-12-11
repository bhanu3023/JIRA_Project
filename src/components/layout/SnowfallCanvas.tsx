'use client';

import { useEffect, useRef } from 'react';

// Fixed, full-viewport, non-interactive snowfall for December -- sits above
// everything (pointer-events: none, so it never blocks a click or a drag)
// and is mounted once, directly in the root layout, so it's the same
// instance across every route including /auth/login (nothing else in this
// app's layout tree wraps both that and the authenticated shell).
//
// Canvas over DOM nodes-per-flake: the latter's cost (layout + a style
// recalc per frame per flake) stops scaling past a handful of flakes, canvas
// doesn't. requestAnimationFrame drives the loop; the Page Visibility API
// pauses it on a hidden tab instead of animating invisibly in the
// background; prefers-reduced-motion skips mounting the canvas at all.
export default function SnowfallCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = window.innerWidth;
    let height = window.innerHeight;
    let running = true;
    let rafId = 0;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    // Density scales with viewport area, not a flat constant, so a phone
    // doesn't get a desktop-monitor's flake count crammed into it. Capped
    // well below "blizzard" -- this stays a light, tasteful flurry that
    // drifts over real content without competing with it for attention.
    const FLAKE_COUNT = Math.min(90, Math.max(35, Math.round((width * height) / 22000)));
    type Flake = { x: number; y: number; r: number; speed: number; drift: number; phase: number; opacity: number };
    const flakes: Flake[] = Array.from({ length: FLAKE_COUNT }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1.2 + Math.random() * 2.4,
      speed: 0.35 + Math.random() * 0.8,
      drift: 0.3 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      opacity: 0.35 + Math.random() * 0.45,
    }));

    let t = 0;
    const draw = () => {
      if (!running) return;
      t += 0.016;
      ctx.clearRect(0, 0, width, height);
      for (const f of flakes) {
        f.y += f.speed;
        f.x += Math.sin(t * f.drift + f.phase) * 0.4;
        if (f.y > height + 4) { f.y = -4; f.x = Math.random() * width; }
        if (f.x > width + 4) f.x = -4;
        if (f.x < -4) f.x = width + 4;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${f.opacity})`;
        ctx.fill();
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);

    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(rafId);
      } else if (!running) {
        running = true;
        rafId = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', resize);

    return () => {
      running = false;
      cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[9999]"
    />
  );
}
