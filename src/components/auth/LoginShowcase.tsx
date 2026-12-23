'use client';

// Right-hand showcase on /auth/login: an animated "ticket routes" diagram
// (channels -> Neutara hub -> queues), floating SLA card, cycling activity
// toast and three stat tiles. EVERYTHING here is example data, by explicit
// request -- the login page makes no API calls and exposes no real metrics.

import { useEffect, useState } from 'react';
import {
  Mail, Globe, Headphones, Sparkles, BellRing, Rocket, CheckCircle2,
  Inbox, Ticket, Timer, type LucideIcon,
} from 'lucide-react';

type Source = { name: string; meta: string; color: string; icon: LucideIcon };
type Queue = { name: string; letter: string; pct: number; color: string };

const SOURCES: Source[] = [
  { name: 'Email',        meta: '1,284 tickets', color: '#2563eb', icon: Mail },
  { name: 'Portal',       meta: '642 tickets',   color: '#a855f7', icon: Globe },
  { name: 'Agent',        meta: '418 tickets',   color: '#10b981', icon: Headphones },
  { name: 'Claude (MCP)', meta: '236 tickets',   color: '#f59e0b', icon: Sparkles },
  { name: 'Alerts',       meta: '97 incidents',  color: '#ec4899', icon: BellRing },
];

const QUEUES: Queue[] = [
  { name: 'L1',        letter: 'L', pct: 75, color: '#2563eb' },
  { name: 'Dev',       letter: 'D', pct: 57, color: '#a855f7' },
  { name: 'QA',        letter: 'Q', pct: 90, color: '#10b981' },
  { name: 'Infra',     letter: 'I', pct: 44, color: '#f59e0b' },
  { name: 'Migration', letter: 'M', pct: 66, color: '#ec4899' },
  { name: 'AI',        letter: 'A', pct: 81, color: '#6366f1' },
];

const TOASTS = [
  { icon: Rocket,       title: 'CF-34661 routed to Infra', tint: '#fde7ef', color: '#e11d48' },
  { icon: CheckCircle2, title: 'IA-25 resolved',           tint: '#dcfce7', color: '#16a34a' },
  { icon: Inbox,        title: 'New ticket from email',    tint: '#dbeafe', color: '#2563eb' },
  { icon: Sparkles,     title: 'AI queue picked up CF-35012', tint: '#ede9fe', color: '#7c3aed' },
];

// Diagram geometry, in viewBox units. The HTML nodes are positioned with
// percentages of the same box, so the container keeps this aspect ratio.
const W = 640;
const H = 400;
const HUB = { x: 320, y: 200, r: 46 };
const SRC_X = 150;  // right edge of source nodes
const DST_X = 490;  // left edge of queue nodes
const srcY = (i: number) => 60 + i * 70;
const dstY = (i: number) => 45 + i * 62;
const srcPath = (i: number) => `M${SRC_X} ${srcY(i)} C ${SRC_X + 90} ${srcY(i)}, ${HUB.x - 80} ${HUB.y}, ${HUB.x - HUB.r - 4} ${HUB.y}`;
const dstPath = (i: number) => `M${HUB.x + HUB.r + 4} ${HUB.y} C ${HUB.x + 80} ${HUB.y}, ${DST_X - 90} ${dstY(i)}, ${DST_X} ${dstY(i)}`;

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

function RoutesDiagram() {
  const [src, setSrc] = useState(0);
  const [dst, setDst] = useState(0);
  const reduced = usePrefersReducedMotion();
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;

  const route = (d: string, color: string, active: boolean, key: string) => (
    <g key={key}>
      <path d={d} fill="none" stroke={color} strokeOpacity={active ? 0.9 : 0.28}
        strokeWidth={active ? 2.2 : 1.4} strokeLinecap="round"
        className={active ? 'login-dash' : undefined}
        strokeDasharray={active ? '4 6' : '2 6'}
        style={{ transition: 'stroke-opacity 200ms, stroke-width 200ms' }} />
      <circle r={active ? 3.5 : 2.5} fill={color} opacity={active ? 1 : 0.55}>
        {!reduced && <animateMotion dur={active ? '2.2s' : '4s'} repeatCount="indefinite" path={d} />}
      </circle>
    </g>
  );

  return (
    <div className="relative rounded-[22px] border border-gray-100 bg-white/90 shadow-[0_1px_2px_rgba(16,24,40,0.04)] px-3 py-4">
      {/* selected-route pill */}
      <div className="absolute left-1/2 -translate-x-1/2 top-3 z-10 flex items-center gap-1.5 rounded-full border border-gray-100 bg-white px-3 py-1 text-[10.5px] font-semibold text-gray-700 shadow-sm whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: SOURCES[src].color }} />
        {SOURCES[src].name} <span className="text-gray-400">→</span> {QUEUES[dst].name}
        <span className="ml-1 text-sky-500">{QUEUES[dst].pct}%</span>
        <span className="font-normal text-gray-400">resolved</span>
      </div>

      <div className="relative w-full" style={{ aspectRatio: `${W} / ${H}` }}>
        <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full" aria-hidden>
          <defs>
            <radialGradient id="login-hub" cx="50%" cy="40%" r="60%">
              <stop offset="0%" stopColor="#6d28d9" />
              <stop offset="100%" stopColor="#3b0ca3" />
            </radialGradient>
          </defs>

          <text x={SRC_X - 65} y={22} textAnchor="middle" className="fill-gray-400" style={{ fontSize: 8.5, letterSpacing: 2, fontWeight: 700 }}>CHANNELS</text>
          <text x={DST_X + 65} y={18} textAnchor="middle" className="fill-gray-400" style={{ fontSize: 8.5, letterSpacing: 2, fontWeight: 700 }}>QUEUES</text>

          {SOURCES.map((s, i) => route(srcPath(i), s.color, i === src, `s${i}`))}
          {QUEUES.map((q, i) => route(dstPath(i), q.color, i === dst, `d${i}`))}

          {/* hub: glow, status ring, spinning arc, core */}
          <circle cx={HUB.x} cy={HUB.y} r={HUB.r + 26} fill="#ede9fe" opacity={0.45} />
          <circle cx={HUB.x} cy={HUB.y} r={HUB.r + 12} fill="none" stroke="#c4b5fd" strokeOpacity={0.6} strokeWidth={1} />
          <circle cx={HUB.x} cy={HUB.y} r={HUB.r + 12} fill="none" stroke="#4c1d95" strokeWidth={3.5}
            strokeLinecap="round" strokeDasharray="70 300" className="login-spin" />
          <circle cx={HUB.x} cy={HUB.y} r={HUB.r} fill="url(#login-hub)" />
          <circle cx={HUB.x} cy={HUB.y} r={HUB.r} fill="none" stroke="#a78bfa" strokeWidth={2} strokeOpacity={0.8} />
          <text x={HUB.x} y={HUB.y - 6} textAnchor="middle" fill="#fff" style={{ fontSize: 10.5, fontWeight: 800 }}>Neutara</text>
          <text x={HUB.x} y={HUB.y + 5} textAnchor="middle" fill="#c4b5fd" style={{ fontSize: 6, letterSpacing: 1.5, fontWeight: 700 }}>STATUS</text>
          <text x={HUB.x} y={HUB.y + 17} textAnchor="middle" fill="#fde68a" style={{ fontSize: 10, fontWeight: 800 }}>Routed</text>

          {[
            { t: 'OPEN',        x: HUB.x - 44, y: HUB.y - 68 },
            { t: 'IN PROGRESS', x: HUB.x + 40, y: HUB.y - 68 },
            { t: 'ROUTED',      x: HUB.x + 76, y: HUB.y + 36 },
            { t: 'RESOLVED',    x: HUB.x,      y: HUB.y + 80 },
            { t: 'TRIAGE',      x: HUB.x - 76, y: HUB.y + 36 },
          ].map((l) => (
            <text key={l.t} x={l.x} y={l.y} textAnchor="middle" className="fill-gray-400" style={{ fontSize: 6.5, letterSpacing: 1, fontWeight: 700 }}>{l.t}</text>
          ))}
        </svg>

        {/* source nodes */}
        {SOURCES.map((s, i) => {
          const Icon = s.icon;
          const active = i === src;
          return (
            <button key={s.name} type="button" tabIndex={-1}
              onMouseEnter={() => setSrc(i)} onFocus={() => setSrc(i)}
              className="absolute flex items-center gap-2 rounded-xl border bg-white px-2 py-1.5 text-left transition-all duration-200"
              style={{
                left: pct(SRC_X - 128, W), width: pct(128, W), top: pct(srcY(i), H), transform: 'translateY(-50%)',
                borderColor: active ? s.color : '#eef0f4',
                boxShadow: active ? `0 0 0 3px ${s.color}22, 0 6px 16px -6px ${s.color}66` : '0 1px 2px rgba(16,24,40,0.05)',
              }}>
              <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-white" style={{ background: s.color }}>
                <Icon size={13} strokeWidth={2.4} />
              </span>
              <span className="min-w-0 leading-tight">
                <span className="block truncate text-[11px] font-bold text-gray-800">{s.name}</span>
                <span className="block truncate text-[9px] text-gray-400">{s.meta}</span>
              </span>
            </button>
          );
        })}

        {/* queue nodes */}
        {QUEUES.map((q, i) => {
          const active = i === dst;
          return (
            <button key={q.name} type="button" tabIndex={-1}
              onMouseEnter={() => setDst(i)} onFocus={() => setDst(i)}
              className="absolute flex items-center gap-2 rounded-xl border bg-white px-2 py-1.5 text-left transition-all duration-200"
              style={{
                left: pct(DST_X, W), width: pct(128, W), top: pct(dstY(i), H), transform: 'translateY(-50%)',
                borderColor: active ? q.color : '#eef0f4',
                boxShadow: active ? `0 0 0 3px ${q.color}22, 0 6px 16px -6px ${q.color}66` : '0 1px 2px rgba(16,24,40,0.05)',
              }}>
              <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-[11px] font-extrabold text-white" style={{ background: q.color }}>
                {q.letter}
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate text-[11px] font-bold text-gray-800">{q.name}</span>
                <span className="block truncate text-[9px] text-gray-400">{q.pct}% resolved</span>
                <span className="mt-0.5 block h-[3px] w-full overflow-hidden rounded-full bg-gray-100">
                  <span className="block h-full rounded-full" style={{ width: `${q.pct}%`, background: q.color }} />
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SlaCard() {
  return (
    <div className="w-[290px] -rotate-3 rounded-[22px] border border-white bg-white/95 px-6 py-5 shadow-[0_20px_50px_-20px_rgba(76,29,149,0.35)]">
      <p className="text-[14px] text-gray-500">SLA compliance</p>
      <div className="mt-1 flex items-end gap-3">
        <span className="text-[44px] font-extrabold leading-none tracking-tight text-[#0f0b2e]">96%</span>
        <span className="mb-1.5 text-[14px] font-bold text-emerald-500">▲ 2 pp</span>
      </div>
      <div className="relative mt-4 h-2 rounded-full bg-gray-100">
        <div className="h-full w-[96%] rounded-full bg-gradient-to-r from-emerald-400 to-emerald-500" />
        <span className="absolute -top-1.5 h-5 w-[2px] rounded bg-[#0f0b2e]" style={{ left: '90%' }} title="Target 90%" />
      </div>
    </div>
  );
}

function ActivityToast() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % TOASTS.length), 3500);
    return () => clearInterval(t);
  }, []);
  const toast = TOASTS[i];
  const Icon = toast.icon;
  return (
    <div className="w-[380px] rounded-[22px] border border-white bg-white/95 px-6 py-5 shadow-[0_20px_50px_-20px_rgba(76,29,149,0.35)]">
      <div key={i} className="login-toast-in flex items-center gap-4">
        <span className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl" style={{ background: toast.tint, color: toast.color }}>
          <Icon size={22} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-[17px] font-bold text-[#0f0b2e]">{toast.title}</p>
          <p className="font-mono text-[12px] text-gray-400">just now</p>
        </div>
      </div>
    </div>
  );
}

function StatCard({ icon: Icon, tint, color, label, value, unit, delta, children }: {
  icon: LucideIcon; tint: string; color: string; label: string; value: string; unit?: string; delta?: string; children?: React.ReactNode;
}) {
  return (
    <div className="rounded-[20px] border border-gray-100 bg-white px-5 py-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: tint, color }}>
          <Icon size={16} />
        </span>
        <span className="truncate text-[14px] text-gray-500">{label}</span>
      </div>
      <p className="mt-3 text-[28px] font-extrabold leading-none tracking-tight text-[#0f0b2e]">
        {value}{unit && <span className="ml-1 text-[18px] font-semibold text-gray-400">{unit}</span>}
      </p>
      {delta && <p className="mt-3 truncate text-[13px] text-gray-500"><span className="font-bold text-emerald-500">▲ {delta}</span> vs yesterday</p>}
      {children}
    </div>
  );
}

export default function LoginShowcase() {
  const [weekday, setWeekday] = useState('');
  useEffect(() => { setWeekday(new Date().toLocaleDateString(undefined, { weekday: 'long' })); }, []);

  return (
    <div className="relative pt-24">
      <div className="login-float absolute left-0 top-0 z-20"><SlaCard /></div>
      <div className="login-float-delay absolute right-0 top-2 z-20"><ActivityToast /></div>

      <div className="relative rounded-[30px] border border-white/80 bg-white/60 p-5 shadow-[0_30px_80px_-30px_rgba(76,29,149,0.35)] backdrop-blur-xl">
        <div className="mb-4 mt-4 flex items-center gap-2.5 px-1">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-[10px] font-extrabold text-indigo-600">NT</span>
          <span className="text-[17px] font-bold text-[#0f0b2e]">Ticket routes</span>
          {weekday && <span className="text-[14px] text-gray-400">· {weekday}</span>}
          <span className="ml-2 flex items-center gap-1.5 text-[14px] font-semibold text-emerald-500">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> Live
          </span>
        </div>

        <RoutesDiagram />

        <div className="mt-4 grid grid-cols-3 gap-4">
          <StatCard icon={Ticket} tint="#eef2ff" color="#4f46e5" label="Tickets today" value="1,284" delta="12%" />
          <StatCard icon={CheckCircle2} tint="#dcfce7" color="#16a34a" label="Resolved" value="1,102" delta="8%" />
          <StatCard icon={Timer} tint="#f3e8ff" color="#9333ea" label="First response" value="14" unit="min">
            <svg viewBox="0 0 120 24" className="mt-3 h-6 w-full" preserveAspectRatio="none" aria-hidden>
              <defs>
                <linearGradient id="login-spark" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#a855f7" stopOpacity="0.25" />
                  <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d="M0 10 C 20 4, 30 20, 50 16 S 80 6, 95 14 S 112 8, 120 4 L120 24 L0 24 Z" fill="url(#login-spark)" />
              <path d="M0 10 C 20 4, 30 20, 50 16 S 80 6, 95 14 S 112 8, 120 4" fill="none" stroke="#9333ea" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </StatCard>
        </div>

        <p className="mt-4 text-center font-mono text-[11px] text-gray-400">
          Example data · hover a channel or queue to trace its route
        </p>
      </div>
    </div>
  );
}
