'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, Eye, MousePointerClick, RefreshCw, X } from 'lucide-react';
import { api } from '@/lib/api';
import { getInitials, timeAgo, cn } from '@/lib/utils';

// Settings > User Management > Live activity (admins only).
// Who is in the app right now, where they are, which ticket they have open,
// and a running log of what people opened and changed. Refreshes every 10s.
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
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function Avatar({ name, url }: { name: string; url: string | null }) {
  if (url) return <img src={url} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />;
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-[12px] font-semibold text-indigo-700">
      {getInitials(name.split(" ")[0], name.split(" ").slice(1).pop())}
    </span>
  );
}

export default function LiveActivity() {
  const [data, setData] = useState<LiveData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [personId, setPersonId] = useState<string | null>(null);
  const [kind, setKind] = useState<'all' | 'action' | 'view'>('all');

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
  const onlineCount = online.filter((u) => u.state === 'online').length;
  const awayCount = online.length - onlineCount;
  const feed = useMemo(() => (data?.feed ?? []).filter((f) => kind === 'all' || f.kind === kind), [data, kind]);
  const personName = personId ? (online.find((u) => u.userId === personId)?.name || data?.feed.find((f) => f.userId === personId)?.name) : null;

  return (
    <div className="space-y-6">
      {/* Online now */}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-60" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-green-500" />
            </span>
            <h2 className="text-[15px] font-semibold text-gray-900">Online now</h2>
            <span className="rounded-full bg-green-50 px-2 py-0.5 text-[12px] font-semibold text-green-700 ring-1 ring-green-100">{onlineCount} active</span>
            {awayCount > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[12px] font-semibold text-amber-700 ring-1 ring-amber-100">{awayCount} away</span>}
          </div>
          <div className="flex items-center gap-2 text-[12px] text-gray-400">
            Updates every 10 seconds
            <button onClick={load} disabled={loading} title="Refresh now"
              className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-50">
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {error && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        {!data && !error ? (
          <div className="py-10 text-center text-sm text-gray-400">Loading live activity…</div>
        ) : online.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-200 py-10 text-center">
            <Activity size={22} className="mx-auto mb-2 text-gray-300" />
            <p className="text-sm font-medium text-gray-600">Nobody else is in the app right now</p>
            <p className="mt-1 text-xs text-gray-400">People appear here as soon as they open any page.</p>
          </div>
        ) : (
          <div className="space-y-5">
          {([
            ['online', 'Active now', 'Using the tool right now', 'bg-green-500'],
            ['away', 'Away', 'Tool is open in a background tab', 'bg-amber-400'],
          ] as const).map(([state, title, hint, dot]) => {
            const group = online.filter((u) => u.state === state);
            if (group.length === 0) return null;
            return (
          <div key={state}>
            <div className="mb-2 flex items-center gap-2">
              <span className={cn('h-2 w-2 rounded-full', dot)} />
              <h3 className="text-[13px] font-semibold text-gray-800">{title}</h3>
              <span className="text-[12px] font-medium text-gray-400">{group.length}</span>
              <span className="text-[12px] text-gray-400">· {hint}</span>
            </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {group.map((u) => (
              <button
                key={u.userId}
                type="button"
                onClick={() => setPersonId(personId === u.userId ? null : u.userId)}
                className={cn(
                  'flex flex-col gap-2.5 rounded-xl border bg-white p-3.5 text-left transition-colors',
                  personId === u.userId ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-gray-200 hover:border-gray-300',
                )}
              >
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <Avatar name={u.name} url={u.avatarUrl} />
                    <span className={cn('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white', u.state === 'online' ? 'bg-green-500' : 'bg-amber-400')} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-gray-900">{u.name}</p>
                    <p className="text-[11.5px] text-gray-500">
                      {u.state === 'online' ? 'Active' : 'Away (tab in background)'} · on this page {durationSince(u.since, nowMs)}
                    </p>
                  </div>
                </div>
                <div className="rounded-lg bg-gray-50 px-3 py-2 text-[12.5px]">
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-gray-400">Where</p>
                  {u.issueKey ? (
                    <Link href={`/issues/${u.issueKey}`} onClick={(e) => e.stopPropagation()} className="mt-0.5 block truncate text-gray-800 hover:text-indigo-700">
                      <span className="font-semibold text-indigo-700">{u.issueKey}</span>
                      {u.issueSummary && <span className="text-gray-600"> — {u.issueSummary}</span>}
                    </Link>
                  ) : (
                    <p className="mt-0.5 truncate font-medium text-gray-800">{u.section}</p>
                  )}
                  <p className="mt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-gray-400">Last action</p>
                  <p className="mt-0.5 truncate text-gray-700">
                    {u.lastAction ? <>{u.lastAction}{u.lastActionAt && <span className="text-gray-400"> · {timeAgo(u.lastActionAt)}</span>}</> : <span className="text-gray-400">Only viewing so far</span>}
                  </p>
                </div>
              </button>
            ))}
          </div>
          </div>
            );
          })}
          </div>
        )}
      </section>

      {/* Activity log */}
      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-gray-900">Activity log</h2>
            {personName && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-2.5 pr-1 text-[12px] font-medium text-indigo-700 ring-1 ring-indigo-100">
                {personName}
                <button onClick={() => setPersonId(null)} aria-label="Show everyone" className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-indigo-100">
                  <X size={11} />
                </button>
              </span>
            )}
          </div>
          <div className="flex rounded-lg bg-gray-100 p-0.5 text-[12px] font-medium">
            {([['all', 'Everything'], ['action', 'Changes'], ['view', 'Pages opened']] as const).map(([k, label]) => (
              <button key={k} onClick={() => setKind(k)}
                className={cn('rounded-md px-2.5 py-1 transition-colors', kind === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700')}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {feed.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-gray-400">No activity recorded yet.</p>
        ) : (
          <div className="max-h-[520px] overflow-auto">
            <table className="w-full text-[13px]">
              <thead className="sticky top-0 bg-gray-50 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-gray-400">
                <tr>
                  <th className="px-4 py-2 font-semibold">Time</th>
                  <th className="px-4 py-2 font-semibold">Person</th>
                  <th className="px-4 py-2 font-semibold">What</th>
                  <th className="px-4 py-2 font-semibold">Where</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {feed.map((f) => (
                  <tr key={f.id} className="hover:bg-gray-50/60">
                    <td className="whitespace-nowrap px-4 py-2 tabular-nums text-gray-500" title={new Date(f.at).toLocaleString()}>
                      {new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      <span className="ml-1.5 text-[11px] text-gray-400">{timeAgo(f.at)}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <button onClick={() => setPersonId(f.userId)} className="font-medium text-gray-800 hover:text-indigo-700">{f.name}</button>
                    </td>
                    <td className="px-4 py-2">
                      <span className="inline-flex items-center gap-1.5">
                        {f.kind === 'action'
                          ? <MousePointerClick size={13} className="shrink-0 text-indigo-500" />
                          : <Eye size={13} className="shrink-0 text-gray-400" />}
                        <span className={f.kind === 'action' ? 'font-medium text-gray-900' : 'text-gray-600'}>{f.detail}</span>
                      </span>
                    </td>
                    <td className="max-w-[360px] truncate px-4 py-2 text-gray-600">
                      {f.issueKey ? (
                        <Link href={`/issues/${f.issueKey}`} className="hover:text-indigo-700">
                          <span className="font-semibold text-indigo-700">{f.issueKey}</span>
                          {f.issueSummary && <span> — {f.issueSummary}</span>}
                        </Link>
                      ) : (f.section || '—')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p className="text-[11.5px] text-gray-400">Only admins can see this page. Activity is kept for 30 days.</p>
    </div>
  );
}
