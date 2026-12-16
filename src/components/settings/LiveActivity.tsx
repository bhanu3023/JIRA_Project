'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, Eye, PencilLine, RefreshCw, Search, Users, X, Zap, Moon, Ticket } from 'lucide-react';
import { api } from '@/lib/api';
import { getInitials, timeAgo, cn } from '@/lib/utils';

// Settings > User Management > Live activity (admins only).
// Layout: four summary tiles; then "People online" (left, two-line rows:
// name over where they are) beside "Live feed" (right, a timeline of what
// people opened and changed); plus "Tickets open right now" when two or more
// people are on the same ticket. Refreshes every 10s.
type OnlineUser = {
  userId: string; name: string; role: string; avatarUrl: string | null;
  state: 'online' | 'away'; path: string; section: string;
  issueKey: string | null; issueSummary: string | null;
  since: string; lastSeen: string; lastAction: string | null; lastActionAt: string | null;
};
type FeedItem = {
  id: string; userId: string; name: string; at: string; kind: 'view' | 'action';
  section: string | null; issueKey: string | null; issueSummary: string | null; detail: string;
};
type LiveData = { serverTime: string; online: OnlineUser[]; feed: FeedItem[] };

const REFRESH_MS = 10_000;

function durationSince(iso: string, nowMs: number) {
  const s = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

const AVATAR_TINTS = ['bg-indigo-100 text-indigo-700', 'bg-sky-100 text-sky-700', 'bg-emerald-100 text-emerald-700', 'bg-amber-100 text-amber-700', 'bg-rose-100 text-rose-700', 'bg-violet-100 text-violet-700'];
function tintFor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
}

function Avatar({ id, name, url, size = 36, state }: { id: string; name: string; url: string | null; size?: number; state?: 'online' | 'away' }) {
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      {url
        ? <img src={url} alt="" className="h-full w-full rounded-full object-cover ring-1 ring-black/5" />
        : <span className={cn('flex h-full w-full items-center justify-center rounded-full font-semibold', tintFor(id))} style={{ fontSize: size * 0.34 }}>{getInitials(name)}</span>}
      {state && (
        <span className={cn('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white', state === 'online' ? 'bg-emerald-500' : 'bg-amber-400')} />
      )}
    </span>
  );
}

function StatTile({ icon, label, value, tone, hint }: { icon: React.ReactNode; label: string; value: number; tone: string; hint: string }) {
  return (
    <div className="flex items-center gap-3.5 rounded-xl border border-gray-200 bg-white px-4 py-3.5">
      <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', tone)}>{icon}</span>
      <div className="min-w-0">
        <p className="text-[22px] font-semibold leading-none tabular-nums text-gray-900">{value}</p>
        <p className="mt-1 text-[12.5px] font-medium text-gray-600">{label}</p>
        <p className="text-[11px] text-gray-400">{hint}</p>
      </div>
    </div>
  );
}

export default function LiveActivity() {
  const [data, setData] = useState<LiveData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [personId, setPersonId] = useState<string | null>(null);
  const [kind, setKind] = useState<'all' | 'action' | 'view'>('all');
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'online' | 'away'>('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = personId ? `?userId=${encodeURIComponent(personId)}&limit=300` : '?limit=300';
      const d = await api.request<LiveData>(`/live-activity${q}`);
      setData(d);
      setError('');
    } catch (e: any) {
      setError(e?.message || 'Could not load live activity');
    } finally {
      setLoading(false);
    }
  }, [personId]);

  useEffect(() => {
    load();
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
    return () => window.clearInterval(t);
  }, [load]);

  const nowMs = data ? new Date(data.serverTime).getTime() : Date.now();
  const online = data?.online ?? [];
  const activeCount = online.filter((u) => u.state === 'online').length;
  const awayCount = online.length - activeCount;
  const changesLastHour = (data?.feed ?? []).filter((f) => f.kind === 'action' && nowMs - new Date(f.at).getTime() < 3600_000).length;

  const people = useMemo(() => {
    const q = search.trim().toLowerCase();
    return online
      .filter((u) => stateFilter === 'all' || u.state === stateFilter)
      .filter((u) => !q || [u.name, u.section, u.issueKey, u.issueSummary].some((v) => v && v.toLowerCase().includes(q)))
      .sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'online' ? -1 : 1));
  }, [online, search, stateFilter]);

  // Tickets that two or more people have open at the same time.
  const sharedTickets = useMemo(() => {
    const byKey = new Map<string, { key: string; summary: string | null; people: OnlineUser[] }>();
    for (const u of online) {
      if (!u.issueKey) continue;
      const e = byKey.get(u.issueKey) || { key: u.issueKey, summary: u.issueSummary, people: [] };
      e.people.push(u);
      byKey.set(u.issueKey, e);
    }
    return Array.from(byKey.values()).filter((t) => t.people.length > 1).sort((a, b) => b.people.length - a.people.length);
  }, [online]);
  const ticketsOpen = new Set(online.map((u) => u.issueKey).filter(Boolean)).size;

  const feed = useMemo(() => (data?.feed ?? []).filter((f) => kind === 'all' || f.kind === kind).slice(0, 120), [data, kind]);
  const personName = personId ? (online.find((u) => u.userId === personId)?.name || data?.feed.find((f) => f.userId === personId)?.name) : null;

  if (!data && !error) {
    return <div className="py-16 text-center text-sm text-gray-400">Loading live activity…</div>;
  }

  return (
    <div className="space-y-5">
      {/* Title row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
          </span>
          <h2 className="text-[16px] font-semibold text-gray-900">Live now</h2>
          <span className="text-[12.5px] text-gray-400">Updated {data ? new Date(data.serverTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'}</span>
        </div>
        <button onClick={load} disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-gray-600 transition-colors hover:border-gray-300 hover:text-gray-900 disabled:opacity-60">
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      {/* Summary tiles */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={<Users size={18} />} label="Online" value={online.length} tone="bg-indigo-50 text-indigo-600" hint="Have the tool open" />
        <StatTile icon={<Zap size={18} />} label="Active" value={activeCount} tone="bg-emerald-50 text-emerald-600" hint="Tool on screen now" />
        <StatTile icon={<Moon size={18} />} label="Away" value={awayCount} tone="bg-amber-50 text-amber-600" hint="Tool in a background tab" />
        <StatTile icon={<PencilLine size={18} />} label="Changes" value={changesLastHour} tone="bg-sky-50 text-sky-600" hint="Saved in the last hour" />
      </div>

      {/* Shared tickets */}
      {sharedTickets.length > 0 && (
        <div className="rounded-xl border border-violet-200 bg-violet-50/60 px-4 py-3">
          <p className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-violet-800">
            <Ticket size={14} /> Same ticket open by more than one person
          </p>
          <div className="flex flex-wrap gap-2">
            {sharedTickets.map((t) => (
              <Link key={t.key} href={`/issues/${t.key}`}
                className="inline-flex max-w-full items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] ring-1 ring-violet-100 transition-colors hover:ring-violet-300">
                <span className="font-semibold text-indigo-700">{t.key}</span>
                <span className="flex -space-x-1.5">
                  {t.people.slice(0, 4).map((p) => <span key={p.userId} title={p.name} className="rounded-full ring-2 ring-white"><Avatar id={p.userId} name={p.name} url={p.avatarUrl} size={20} /></span>)}
                </span>
                <span className="truncate text-gray-600">{t.people.map((p) => p.name.split(' ')[0]).join(', ')}</span>
              </Link>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* People online */}
        <section className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <div className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3">
            <h3 className="text-[14px] font-semibold text-gray-900">People online</h3>
            <div className="flex rounded-lg bg-gray-100 p-0.5 text-[12px] font-medium">
              {([['all', `All ${online.length}`], ['online', `Active ${activeCount}`], ['away', `Away ${awayCount}`]] as const).map(([k, label]) => (
                <button key={k} onClick={() => setStateFilter(k)}
                  className={cn('rounded-md px-2.5 py-1 transition-colors', stateFilter === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700')}>
                  {label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex w-full items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 sm:w-60">
              <Search size={13} className="shrink-0 text-gray-400" />
              <input id="live-activity-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or ticket"
                className="w-full bg-transparent text-[12.5px] text-gray-800 outline-none placeholder:text-gray-400" />
            </div>
          </div>

          {people.length === 0 ? (
            <div className="py-12 text-center">
              <Activity size={22} className="mx-auto mb-2 text-gray-300" />
              <p className="text-sm text-gray-500">{online.length === 0 ? 'Nobody is in the tool right now.' : 'No one matches this filter.'}</p>
            </div>
          ) : (
            <ul className="max-h-[560px] divide-y divide-gray-100 overflow-auto">
              {people.map((u) => {
                const selected = personId === u.userId;
                return (
                  <li key={u.userId}>
                    <button type="button" onClick={() => setPersonId(selected ? null : u.userId)}
                      className={cn('flex w-full items-center gap-3.5 px-4 py-3 text-left transition-colors', selected ? 'bg-indigo-50/70' : 'hover:bg-gray-50')}>
                      <Avatar id={u.userId} name={u.name} url={u.avatarUrl} state={u.state} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-gray-900">{u.name}</span>
                          <span className={cn('rounded-full px-1.5 py-px text-[10.5px] font-semibold',
                            u.state === 'online' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>
                            {u.state === 'online' ? 'Active' : 'Away'}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[12.5px] text-gray-500">
                          {u.issueKey ? (
                            <Link href={`/issues/${u.issueKey}`} onClick={(e) => e.stopPropagation()} className="hover:text-indigo-700">
                              <span className="font-semibold text-indigo-600">{u.issueKey}</span>
                              {u.issueSummary && <span> · {u.issueSummary}</span>}
                            </Link>
                          ) : <span>{u.section}</span>}
                        </div>
                      </div>
                      <div className="hidden shrink-0 text-right sm:block">
                        <p className="text-[12px] tabular-nums text-gray-500">{durationSince(u.since, nowMs)} on page</p>
                        <p className="mt-0.5 max-w-[200px] truncate text-[11.5px] text-gray-400">
                          {u.lastAction ? `${u.lastAction} · ${timeAgo(u.lastActionAt || u.lastSeen)}` : 'Viewing only'}
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Live feed */}
        <section className="flex flex-col overflow-hidden rounded-xl border border-gray-200 bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="text-[14px] font-semibold text-gray-900">Live feed</h3>
              {personName && (
                <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-2 pr-1 text-[11.5px] font-medium text-indigo-700 ring-1 ring-indigo-100">
                  <span className="truncate">{personName}</span>
                  <button onClick={() => setPersonId(null)} aria-label="Show everyone" className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:bg-indigo-100"><X size={11} /></button>
                </span>
              )}
            </div>
            <div className="flex shrink-0 rounded-lg bg-gray-100 p-0.5 text-[11.5px] font-medium">
              {([['all', 'All'], ['action', 'Changes'], ['view', 'Views']] as const).map(([k, label]) => (
                <button key={k} onClick={() => setKind(k)}
                  className={cn('rounded-md px-2 py-1 transition-colors', kind === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700')}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {feed.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-gray-400">No activity yet.</p>
          ) : (
            <ol className="max-h-[560px] overflow-auto px-4 py-3">
              {feed.map((f, i) => (
                <li key={f.id} className="relative flex gap-3 pb-4 last:pb-0">
                  {i < feed.length - 1 && <span aria-hidden="true" className="absolute left-[11px] top-6 h-[calc(100%-18px)] w-px bg-gray-100" />}
                  <span className={cn('relative z-[1] mt-0.5 flex h-[23px] w-[23px] shrink-0 items-center justify-center rounded-full ring-4 ring-white',
                    f.kind === 'action' ? 'bg-sky-50 text-sky-600' : 'bg-gray-100 text-gray-400')}>
                    {f.kind === 'action' ? <PencilLine size={12} /> : <Eye size={12} />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] leading-snug text-gray-700">
                      <button onClick={() => setPersonId(f.userId)} className="font-semibold text-gray-900 hover:text-indigo-700">{f.name}</button>{' '}
                      <span className={f.kind === 'action' ? 'text-gray-800' : 'text-gray-500'}>{f.detail.charAt(0).toLowerCase() + f.detail.slice(1)}</span>
                    </p>
                    {f.issueKey ? (
                      <Link href={`/issues/${f.issueKey}`} className="mt-0.5 block truncate text-[12px] text-gray-500 hover:text-indigo-700">
                        <span className="font-semibold text-indigo-600">{f.issueKey}</span>{f.issueSummary && <> · {f.issueSummary}</>}
                      </Link>
                    ) : f.section && f.kind === 'action' ? <p className="mt-0.5 text-[12px] text-gray-500">{f.section}</p> : null}
                    <p className="mt-0.5 text-[11px] text-gray-400" title={new Date(f.at).toLocaleString()}>{timeAgo(f.at)}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <p className="text-[11.5px] text-gray-400">
        {ticketsOpen} ticket{ticketsOpen === 1 ? '' : 's'} open right now · Only admins can see this page · History is kept for 30 days
      </p>
    </div>
  );
}
