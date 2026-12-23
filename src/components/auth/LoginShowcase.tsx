'use client';

// Right-hand showcase on /auth/login: a small self-running ticket board.
// Example tickets advance Open -> In Progress -> Routed -> Resolved every few
// seconds while their SLA timers tick down. EVERYTHING here is example data,
// by explicit request -- the login page makes no API calls.

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Timer, Mail, Globe, Headphones, Sparkles, type LucideIcon } from 'lucide-react';

type Stage = 0 | 1 | 2 | 3;
type Ticket = {
  id: number;
  key: string;
  summary: string;
  queue: string;
  priority: 'High' | 'Medium' | 'Low';
  channel: LucideIcon;
  assignee: string;
  stage: Stage;
  sla: number;      // seconds left on the SLA clock
  moved: number;    // tick when it last changed stage (for ordering)
};

const COLUMNS: { name: string; dot: string }[] = [
  { name: 'Open',        dot: '#94a3b8' },
  { name: 'In Progress', dot: '#0ea5e9' },
  { name: 'Routed',      dot: '#f59e0b' },
  { name: 'Resolved',    dot: '#10b981' },
];

const QUEUE_COLORS: Record<string, { bg: string; fg: string }> = {
  L1:        { bg: '#e0e7ff', fg: '#3730a3' },
  Dev:       { bg: '#f3e8ff', fg: '#7e22ce' },
  QA:        { bg: '#dcfce7', fg: '#15803d' },
  Infra:     { bg: '#fef3c7', fg: '#b45309' },
  Migration: { bg: '#fce7f3', fg: '#be185d' },
  AI:        { bg: '#e0f2fe', fg: '#0369a1' },
};

const PRIORITY_DOT = { High: '#ef4444', Medium: '#f59e0b', Low: '#22c55e' };

// Pool the board draws new tickets from, in order, looping.
const POOL: Omit<Ticket, 'id' | 'stage' | 'moved'>[] = [
  { key: 'CF-35012', summary: 'Slack export stuck at 82%',            queue: 'Migration', priority: 'High',   channel: Mail,       assignee: 'RK', sla: 2 * 3600 + 610 },
  { key: 'IA-25',    summary: 'New laptop VPN access',                 queue: 'L1',        priority: 'Low',    channel: Globe,      assignee: 'SM', sla: 5 * 3600 + 120 },
  { key: 'CF-34661', summary: 'Tomcat 14 out of disk space',           queue: 'Infra',     priority: 'High',   channel: Sparkles,   assignee: 'AV', sla: 45 * 60 + 30 },
  { key: 'CF-35020', summary: 'Permissions missing after Box move',    queue: 'Dev',       priority: 'Medium', channel: Headphones, assignee: 'PN', sla: 3 * 3600 + 900 },
  { key: 'CF-35031', summary: 'Regression on Teams chat replies',      queue: 'QA',        priority: 'Medium', channel: Mail,       assignee: 'DJ', sla: 4 * 3600 + 40 },
  { key: 'CF-35044', summary: 'Summarise duplicate tickets',           queue: 'AI',        priority: 'Low',    channel: Globe,      assignee: 'BT', sla: 6 * 3600 + 300 },
  { key: 'CF-35058', summary: 'Gmail to Outlook delta failing',        queue: 'Migration', priority: 'High',   channel: Headphones, assignee: 'KS', sla: 1 * 3600 + 1500 },
  { key: 'SB-112',   summary: 'Grafana alert: queue latency',          queue: 'Infra',     priority: 'Medium', channel: Sparkles,   assignee: 'AV', sla: 2 * 3600 + 200 },
];

function initialTickets(): { tickets: Ticket[]; next: number } {
  const stages: Stage[] = [0, 0, 1, 1, 2, 3];
  return {
    tickets: stages.map((stage, i) => ({ ...POOL[i], id: i, stage, moved: -i })),
    next: stages.length,
  };
}

function fmtSla(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`;
}

function TicketCard({ t, fresh }: { t: Ticket; fresh: boolean }) {
  const q = QUEUE_COLORS[t.queue];
  const Channel = t.channel;
  const resolved = t.stage === 3;
  const urgent = !resolved && t.sla < 3600;
  return (
    <div className={`rounded-xl border bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition-shadow ${fresh ? 'login-card-in border-[#0129AC]/40 ring-2 ring-[#0129AC]/15' : 'border-slate-200'}`}>
      <div className="flex items-center gap-1.5">
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: PRIORITY_DOT[t.priority] }} title={`${t.priority} priority`} />
        <span className={`text-[11px] font-bold tracking-tight ${resolved ? 'text-slate-400 line-through decoration-slate-300' : 'text-slate-500'}`}>{t.key}</span>
        <Channel size={11} className="ml-auto text-slate-300" />
      </div>
      <p className={`mt-1.5 line-clamp-2 text-[12.5px] font-semibold leading-snug ${resolved ? 'text-slate-400' : 'text-slate-800'}`}>{t.summary}</p>
      <div className="mt-2.5 flex items-center gap-1.5">
        <span className="rounded-md px-1.5 py-0.5 text-[10px] font-bold" style={{ background: q.bg, color: q.fg }}>{t.queue}</span>
        {resolved ? (
          <span className="flex items-center gap-1 text-[10.5px] font-semibold text-emerald-600"><CheckCircle2 size={11} /> SLA met</span>
        ) : (
          <span className={`flex items-center gap-1 font-mono text-[10.5px] ${urgent ? 'font-bold text-rose-500' : 'text-slate-500'}`}>
            <Timer size={11} /> {fmtSla(t.sla)}
          </span>
        )}
        <span className="ml-auto flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-[8.5px] font-bold text-white">{t.assignee}</span>
      </div>
    </div>
  );
}

export default function LoginShowcase() {
  const [state, setState] = useState(initialTickets);
  const [lastMoved, setLastMoved] = useState<number | null>(null);
  const tick = useRef(0);

  // SLA clocks.
  useEffect(() => {
    const t = setInterval(() => {
      setState((s) => ({ ...s, tickets: s.tickets.map((x) => (x.stage === 3 ? x : { ...x, sla: Math.max(0, x.sla - 1) })) }));
    }, 1000);
    return () => clearInterval(t);
  }, []);

  // Move the ticket that has waited longest one column right; keep the
  // board topped up with new Open tickets and trim old Resolved ones.
  useEffect(() => {
    const t = setInterval(() => {
      tick.current += 1;
      const now = tick.current;
      setState((s) => {
        let tickets = [...s.tickets];
        let next = s.next;
        const movable = tickets.filter((x) => x.stage < 3).sort((a, b) => a.moved - b.moved);
        const pick = movable[0];
        if (pick) {
          tickets = tickets.map((x) => (x.id === pick.id ? { ...x, stage: (x.stage + 1) as Stage, moved: now } : x));
          setLastMoved(pick.id);
        }
        const resolved = tickets.filter((x) => x.stage === 3).sort((a, b) => a.moved - b.moved);
        if (resolved.length > 2) tickets = tickets.filter((x) => x.id !== resolved[0].id);
        if (tickets.filter((x) => x.stage === 0).length < 2) {
          tickets.push({ ...POOL[next % POOL.length], id: next, stage: 0, moved: now + 0.5 });
          next += 1;
        }
        return { tickets, next };
      });
    }, 2600);
    return () => clearInterval(t);
  }, []);

  const resolvedToday = 1102 + state.next;

  return (
    <div className="relative">
      <div className="rounded-[24px] border border-slate-200 bg-white/80 shadow-[0_24px_60px_-28px_rgba(1,41,172,0.35)] backdrop-blur">
        {/* board header */}
        <div className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
          <div>
            <p className="text-[15px] font-bold text-slate-900">Support board</p>
            <p className="text-[12px] text-slate-400">All queues · today</p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {['All', 'Dev', 'Infra', 'Migration'].map((f, i) => (
              <span key={f} className={`rounded-full px-3 py-1 text-[11.5px] font-semibold ${i === 0 ? 'bg-[#0129AC] text-white' : 'bg-slate-100 text-slate-500'}`}>{f}</span>
            ))}
          </div>
        </div>

        {/* columns */}
        <div className="grid grid-cols-4 gap-3 p-4">
          {COLUMNS.map((col, ci) => {
            const items = state.tickets.filter((x) => x.stage === ci).sort((a, b) => b.moved - a.moved);
            return (
              <div key={col.name} className="flex min-h-[340px] flex-col rounded-2xl bg-slate-50/80 p-2.5">
                <div className="mb-2.5 flex items-center gap-2 px-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: col.dot }} />
                  <span className="text-[12px] font-bold uppercase tracking-wide text-slate-600">{col.name}</span>
                  <span className="ml-auto rounded-md bg-white px-1.5 text-[11px] font-semibold text-slate-400 shadow-sm">{items.length}</span>
                </div>
                <div className="flex flex-col gap-2.5">
                  {items.map((t) => <TicketCard key={`${t.id}-${t.stage}`} t={t} fresh={t.id === lastMoved} />)}
                </div>
              </div>
            );
          })}
        </div>

        {/* footer strip */}
        <div className="flex items-center gap-6 border-t border-slate-100 px-6 py-4 text-[13px]">
          <span className="text-slate-500">Resolved today <span className="ml-1 font-bold text-slate-900">{resolvedToday.toLocaleString()}</span></span>
          <span className="text-slate-500">Within SLA <span className="ml-1 font-bold text-emerald-600">96%</span></span>
          <span className="text-slate-500">Avg first response <span className="ml-1 font-bold text-slate-900">14 min</span></span>
          <span className="ml-auto font-mono text-[11px] text-slate-400">Example data</span>
        </div>
      </div>
    </div>
  );
}
