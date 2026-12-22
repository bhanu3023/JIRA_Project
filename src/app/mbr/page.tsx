'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useStore } from '@/store';
import { api } from '@/lib/api';
import { BarChart2, Calendar, X, Users, AlertTriangle, Clock, UserX, ChevronUp, ChevronDown, Download } from 'lucide-react';
import AccessGate from '@/components/ui/AccessGate';

const PRIVILEGED_ROLES = ['admin'];

type DeptRow = { dept: string; open: number; unassigned: number; old30: number; overdue: number; slaBreached: number };
type PersonRow = {
  dept: string; assigneeId: string; name: string; email: string;
  openCount: number; stale: number; missing: number; overdue: number;
  closed: number; noClosure: number; screenshots: number; screenshotPct: number | null;
  hygieneScore: number; grade: 'great' | 'ok' | 'poor';
};

const GRADE_STYLE: Record<string, string> = {
  great: 'bg-green-50 text-green-700',
  ok:    'bg-amber-50 text-amber-700',
  poor:  'bg-red-50 text-red-700',
};
const GRADE_LABEL: Record<string, string> = { great: 'Great', ok: 'Needs attention', poor: 'Poor' };

// Migration ENT/SMB's "Overall Score" replaces the deduction-based Hygiene
// score for just these two teams (see reports/mbr-team in jira-pg-api.ts).
// colorTier and ratingText use deliberately different thresholds (80 vs 85) —
// not reconciled, per the spec this was built from.
const SCORE_TIER_STYLE: Record<string, string> = {
  good:  'bg-green-50 text-green-700',
  amber: 'bg-amber-50 text-amber-700',
  bad:   'bg-red-50 text-red-700',
  '':    'bg-gray-50 text-gray-500',
};

// One date format for every MBR table and export, e.g. "22 Dec 2026".
const DATE_FMT: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric' };
function fmtDate(d: string | number | Date | null | undefined): string {
  return d ? new Date(d).toLocaleDateString('en-GB', DATE_FMT) : '';
}
function fmtDateTime(d: string | number | Date | null | undefined): string {
  return d ? new Date(d).toLocaleString('en-GB', { ...DATE_FMT, hour: '2-digit', minute: '2-digit' }) : '';
}

type DownloadNotice = { tone: 'error' | 'warn'; text: string } | null;
function DownloadNoticeBanner({ notice, onClose }: { notice: DownloadNotice; onClose: () => void }) {
  if (!notice) return null;
  const red = notice.tone === 'error';
  return (
    <div className={`${red ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'} border rounded-xl px-4 py-3 flex items-start gap-3`}>
      <AlertTriangle size={18} className={`${red ? 'text-red-500' : 'text-amber-500'} flex-shrink-0 mt-0.5`} />
      <p className={`flex-1 text-[12.5px] ${red ? 'text-red-700' : 'text-amber-800'}`}>{notice.text}</p>
      <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={14} /></button>
    </div>
  );
}

function Card({ label, value, tone, icon, sub }: { label: string; value: React.ReactNode; tone?: 'warn' | 'bad'; icon: React.ReactNode; sub?: string }) {
  const valueColor = tone === 'bad' ? 'text-red-600' : tone === 'warn' ? 'text-amber-600' : 'text-gray-800';
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start justify-between">
      <div>
        <p className={`text-[24px] font-bold ${valueColor}`}>{value}</p>
        <p className="text-[12px] text-gray-500 mt-0.5">{label}</p>
        {sub && <p className="text-[11px] text-gray-400 mt-0.5">{sub}</p>}
      </div>
      <div className="text-gray-300">{icon}</div>
    </div>
  );
}

const TOP_TABS = [
  { id: 'department', label: 'By Department' },
  { id: 'eng', label: 'Customer Engineering' },
  { id: 'qa', label: 'QA' },
  { id: 'infra', label: 'Infra' },
  { id: 'ent', label: 'Migration - ENT' },
  { id: 'smb', label: 'Migration - SMB' },
] as const;
type TopTab = (typeof TOP_TABS)[number]['id'];

function pct(numerator: number, denominator: number): string {
  return denominator > 0 ? `${Math.round((numerator / denominator) * 100)}%` : '—';
}

// Renders a decimal-hours duration as H:MM:SS (e.g. 2.9 -> "2:54:00") for
// the MBR per-person summary's Avg. resolution / Avg. response time columns,
// per explicit request -- replaces the previous plain-hours / plain-minutes
// display.
function formatHms(hoursDecimal: number): string {
  const totalSeconds = Math.round(hoursDecimal * 3600);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function csvCell(value: unknown): string {
  const s = value == null ? '' : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Downloads the per-person rows currently on screen as a CSV — same data the
// table already shows, just exported, so there's no separate export request
// to the server or extra column list to keep in sync.
function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(','));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function DownloadButton({ onClick, label = 'Download', busy }: { onClick: () => void; label?: string; busy?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <Download size={13} /> {busy ? 'Downloading…' : label}
    </button>
  );
}

// Customer Engineering / QA / Infra / Migration ENT / Migration SMB — live
// from this app's own issues table, scoped to whatever date range is
// selected above. This app doesn't track first-response SLA, so that count
// always reads 0/0.
function factorTooltip(factors: { label: string; score: number | null }[] | undefined): string {
  if (!factors || !factors.length) return '';
  return factors.map((f) => `${f.label}: ${f.score === null ? 'N.A.' : `${f.score}/10`}`).join('\n');
}

function TeamTab({ team, dateFrom, dateTo, staleDays }: { team: 'eng' | 'qa' | 'infra' | 'ent' | 'smb'; dateFrom: string; dateTo: string; staleDays: number }) {
  const isEntSmb = team === 'ent' || team === 'smb';
  const [person, setPerson] = useState('');
  const [people, setPeople] = useState<any[]>([]);
  const [monthly, setMonthly] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({ total: 0, resolved: 0, rbBreached: 0, rbTracked: 0, frbBreached: 0, frbTracked: 0 });
  const [tickets, setTickets] = useState<any[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<DownloadNotice>(null);
  const [downloading, setDownloading] = useState(false);
  // Guards against an earlier, slower fetch (e.g. the empty-date-range
  // request every MBR page load fires first, which can pull 15,000+ tickets
  // and take far longer than a subsequent narrower one) resolving AFTER a
  // later, correctly-scoped fetch already rendered its data -- without this,
  // that stale response's error/empty result silently overwrites the good
  // one already on screen. Confirmed for real: the date-range filter shown
  // in the UI matched a fast, successful request in the server logs, but the
  // error banner was actually from an earlier unbounded request that was
  // still in flight when the scoped one finished first.
  const mainFetchIdRef = useRef(0);
  const drillFetchIdRef = useRef(0);

  type DrillFilter = 'all' | 'resolved' | 'rb' | 'stale' | 'missing' | 'overdue' | 'noComment' | 'noScreenshot' | 'noRcaFix' | 'hasResolutionTime';
  const [drillDown, setDrillDown] = useState<{ person?: string; month?: string; filter: DrillFilter; label: string } | null>(null);
  const [drillTickets, setDrillTickets] = useState<any[]>([]);
  const [drillTotal, setDrillTotal] = useState(0);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState<string | null>(null);
  // Internal (self-raised, or raised by QA) vs External split -- only ever
  // shown for the Total/Resolved drill-downs, per the request that asked for
  // it specifically there (not the hygiene-column drill-downs).
  const [drillSegment, setDrillSegment] = useState<'internal' | 'external'>('internal');
  const drillSegmentable = drillDown?.filter === 'all' || drillDown?.filter === 'resolved';
  const openDrill = (filter: DrillFilter, personEmail: string | undefined, label: string, month?: string) => {
    setDrillSegment('internal');
    setDrillDown({ person: personEmail, filter, label, month });
  };

  useEffect(() => {
    const requestId = ++mainFetchIdRef.current;
    setLoading(true);
    setError(null);
    api.getMbrTeamData(team, dateFrom || undefined, dateTo || undefined, person || undefined, undefined, staleDays)
      .then((d) => {
        if (requestId !== mainFetchIdRef.current) return; // a newer fetch already superseded this one
        setPeople(d.people); setMonthly(d.monthly); setSummary(d.summary); setTickets(d.tickets); setTotalMatched(d.totalMatched);
      })
      .catch((err) => {
        if (requestId !== mainFetchIdRef.current) return;
        setPeople([]); setMonthly([]); setTickets([]); setError(err?.message || 'Failed to load MBR data');
      })
      .finally(() => { if (requestId === mainFetchIdRef.current) setLoading(false); });
  }, [team, dateFrom, dateTo, person, staleDays]);

  useEffect(() => {
    if (!drillDown) return;
    const requestId = ++drillFetchIdRef.current;
    setDrillLoading(true);
    setDrillError(null);
    const segmentable = drillDown.filter === 'all' || drillDown.filter === 'resolved';
    api.getMbrTeamData(team, dateFrom || undefined, dateTo || undefined, drillDown.person, drillDown.filter === 'all' ? undefined : drillDown.filter, undefined, segmentable ? drillSegment : undefined, drillDown.month)
      .then((d) => {
        if (requestId !== drillFetchIdRef.current) return;
        setDrillTickets(d.tickets); setDrillTotal(d.totalMatched);
      })
      .catch((err) => {
        if (requestId !== drillFetchIdRef.current) return;
        setDrillTickets([]); setDrillTotal(0); setDrillError(err?.message || 'Failed to load tickets');
      })
      .finally(() => { if (requestId === drillFetchIdRef.current) setDrillLoading(false); });
  }, [drillDown, team, dateFrom, dateTo, drillSegment]);

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 flex items-center justify-center py-20">
        <div className="w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-5 flex items-start gap-3">
        <AlertTriangle size={20} className="text-red-500 flex-shrink-0 mt-0.5" />
        <div>
          <p className="text-[13px] font-semibold text-red-700">Couldn't load this tab's data</p>
          <p className="text-[12.5px] text-red-600 mt-0.5">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DownloadNoticeBanner notice={downloadNotice} onClose={() => setDownloadNotice(null)} />
      <p className="text-[12px] text-gray-400 -mt-2">
        Live data, scoped to the date range above. First response SLA is not tracked in this app. Hygiene score starts at 100 and loses points for stale, missing-detail and overdue open tickets, and for resolved tickets without a proper closing status, a screenshot, an RCA/Fix Description or a real closing comment.
        {isEntSmb && ' Overall Score is an average of Summary Quality, Description Quality, SLA Compliance, Closing Comments, and Screenshot Evidence (0-10 each, /100 total) — hover a score for the breakdown. Its color tier (green ≥80, amber ≥60) and its Good/Poor label (≥85) use different cutoffs on purpose.'}
      </p>

      <div className="flex items-center gap-3">
        <label className="text-[12px] text-gray-500 font-medium">Person</label>
        <select value={person} onChange={(e) => setPerson(e.target.value)}
          className="border border-gray-300 rounded-lg px-3 py-1.5 text-[12.5px] text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 min-w-[220px]">
          <option value="">All ({summary.total} tickets)</option>
          {people.map((p) => <option key={p.email} value={p.email}>{p.name} ({p.total})</option>)}
        </select>
      </div>

      {/* Summary — Section 4.12 "Summary" (4 cards, for selected person or whole team) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card label="Total tickets" value={summary.total} icon={<Users size={22} />} />
        <Card label="Resolved tickets" sub={pct(summary.resolved, summary.total)} icon={<Users size={22} />}
          tone={summary.total > 0 && summary.resolved / summary.total < 0.7 ? 'warn' : undefined}
          value={<button onClick={() => openDrill('resolved', person || undefined, `Resolved tickets — ${person ? (people.find((p) => p.email === person)?.name || person) : 'All'}`)} className="hover:underline">{summary.resolved}</button>} />
        <Card label="Resolution SLA breached" icon={<AlertTriangle size={22} />} tone={summary.rbBreached > 0 ? 'bad' : undefined}
          value={<button onClick={() => openDrill('rb', person || undefined, `Resolution SLA breached — ${person ? (people.find((p) => p.email === person)?.name || person) : 'All'}`)} className="hover:underline">{summary.rbBreached} / {summary.rbTracked}</button>} />
        <Card label="First response SLA breached" value={<span className="text-[16px] font-semibold text-gray-400">Not tracked</span>} icon={<AlertTriangle size={22} />} />
      </div>

      {/* Hygiene / closing-comment / RCA compliance — same formula as the By Department tab (ENT/SMB show Overall Score instead) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start justify-between">
          {isEntSmb ? (
            <div>
              <span title={factorTooltip(summary.factors)} className={`inline-flex items-center px-3 py-1.5 rounded-full text-[15px] font-bold ${SCORE_TIER_STYLE[summary.colorTier || '']}`}>
                {summary.overallScore100 === null ? 'N.A.' : `${summary.overallScore100}/100`} · {summary.ratingText}
              </span>
              <p className="text-[12px] text-gray-500 mt-2">Overall Score</p>
            </div>
          ) : (
            <div>
              <span className={`inline-flex items-center px-3 py-1.5 rounded-full text-[15px] font-bold ${GRADE_STYLE[summary.grade as string]}`}>
                {summary.hygieneScore} · {GRADE_LABEL[summary.grade as string]}
              </span>
              <p className="text-[12px] text-gray-500 mt-2">Hygiene score</p>
            </div>
          )}
        </div>
        <Card label="Closing comment quality" value={summary.closingCommentPct === null ? '—' : `${summary.closingCommentPct}%`}
          sub="Closed tickets with a real closing comment" icon={<Users size={22} />}
          tone={summary.closingCommentPct !== null && summary.closingCommentPct < 50 ? 'warn' : undefined} />
        <Card label="RCA / Fix Description compliance" value={summary.rcaFixPct === null ? '—' : `${summary.rcaFixPct}%`}
          sub="Closed tickets with a root cause or fix description" icon={<Users size={22} />}
          tone={summary.rcaFixPct !== null && summary.rcaFixPct < 50 ? 'warn' : undefined} />
      </div>

      {/* Monthly summary — Section 4.12, team-wide regardless of person filter */}
      {monthly.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-100">
            <h3 className="text-[14px] font-semibold text-gray-700">Monthly summary</h3>
            {/* Makes the active scope explicit right on the table itself --
                confirmed for real that "no filter set" (showing the last 12
                months, the fallback when dateFrom/dateTo are both empty) got
                mistaken for a bug, since nothing on screen said whether a
                range was actually applied. */}
            <p className="text-[11.5px] text-gray-400 mt-0.5">
              {dateFrom || dateTo
                ? `Showing ${dateFrom ? new Date(dateFrom + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : 'the beginning'} to ${dateTo ? new Date(dateTo + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : 'now'}`
                : 'No date range selected — showing the most recent 12 months'}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Month</th>
                  <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Total tickets</th>
                  <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Resolved tickets</th>
                  <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Resolution SLA breached</th>
                  <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Breach rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {monthly.map((m) => (
                  <tr key={m.label} className="hover:bg-gray-50 transition-colors">
                    <td className="px-5 py-3 text-[13px] font-medium text-gray-800">{m.label}</td>
                    <td className="px-5 py-3 text-[13px] text-gray-700">
                      <button onClick={() => openDrill('all', person || undefined, `All tickets — ${m.label}`, m.label)} className="hover:underline">{m.total}</button>
                    </td>
                    <td className="px-5 py-3 text-[13px] text-gray-700">
                      <button onClick={() => openDrill('resolved', person || undefined, `Resolved tickets — ${m.label}`, m.label)} className="hover:underline">{m.resolved}</button>{' '}
                      <span className="text-gray-400">({pct(m.resolved, m.total)})</span>
                    </td>
                    <td className={`px-5 py-3 text-[13px] ${m.rbBreached > 0 ? 'text-red-600' : 'text-gray-700'}`}>{m.rbBreached} / {m.rbTracked}</td>
                    <td className="px-5 py-3 text-[13px] text-gray-700">{pct(m.rbBreached, m.rbTracked)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Per-person SLA summary — Section 4.12 */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-gray-700">Per-person SLA summary</h3>
          {people.length > 0 && (
            <DownloadButton
              label="Download tickets"
              busy={downloading}
              onClick={async () => {
                // One row per ticket, fetched per PERSON rather than sliced out of
                // one bulk team-wide list. That bulk list only carries a ticket's
                // CURRENT assignee, but a person's Total tickets count (p.total,
                // above) also credits them for tickets they only have a historical
                // "worked on" record for (matchedViaPersonHistory) which are now
                // assigned to someone else -- grouping by current-assignee name
                // silently dropped exactly those rows, which is why a person
                // showing 50 total only ever produced ~25-30 rows in the CSV.
                // Fetching each person with their own `person=email` scope (the
                // same query the UI's own drill-down modal uses) picks up both
                // categories, so the export always matches their real total. A
                // ticket can legitimately appear under more than one person here
                // (current owner + whoever historically worked it) -- that's the
                // same intentional double-credit the Total tickets column itself
                // already reflects, not a duplicate bug.
                setDownloading(true);
                setDownloadNotice(null);
                try {
                  const targets = person ? people.filter((p) => p.email === person) : people;
                  const perPerson = await Promise.all(targets.map((p) =>
                    api.getMbrTeamData(team, dateFrom || undefined, dateTo || undefined, p.email, undefined, staleDays, undefined, undefined, true)
                      .then((d) => ({ p, tickets: d.tickets as any[], totalMatched: d.totalMatched as number })),
                  ));
                  const rows: unknown[][] = [];
                  const truncated: string[] = [];
                  for (const { p, tickets: ts, totalMatched: tm } of perPerson) {
                    if (tm > ts.length) truncated.push(p.name);
                    for (const t of ts) {
                      rows.push([
                        p.name, p.email,
                        t.key, t.project, t.assignee, t.status, t.summary, t.reporter,
                        fmtDateTime(t.created),
                        fmtDateTime(t.updated),
                        fmtDateTime(t.resolved),
                        t.rb === true ? 'Yes' : t.rb === false ? 'No' : 'N/A',
                        t.matchedViaPersonHistory ? 'Yes' : 'No',
                      ]);
                    }
                  }
                  downloadCsv(
                    `mbr-${team}-tickets-by-person-${new Date().toISOString().slice(0, 10)}.csv`,
                    ['Person', 'Person Email', 'Ticket', 'Board', 'Current Assignee', 'Status', 'Summary', 'Reporter', 'Created', 'Updated', 'Resolved', 'Resolution SLA Breached', 'Historical Credit Only'],
                    rows,
                  );
                  if (truncated.length) {
                    setDownloadNotice({ tone: 'warn', text: `Some people had more tickets than could be exported in one go: ${truncated.join(', ')}. Narrow the date range and retry for those.` });
                  }
                } catch (err: any) {
                  setDownloadNotice({ tone: 'error', text: err?.message || 'Download failed. Please try again.' });
                } finally {
                  setDownloading(false);
                }
              }}
            />
          )}
        </div>
        {people.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Users size={36} className="text-gray-200 mb-3" />
            <p className="text-[14px] font-medium text-gray-400">No tracked tickets for this selection</p>
          </div>
        ) : (
          <div className="overflow-auto max-h-[560px]">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Name</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Total tickets</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Resolved tickets</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Resolution SLA breached</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200" title="Total time each ticket stood with this person in this queue (until resolved or moved on, excluding SLA pause statuses), divided by the number of tickets. Tickets assigned to the person before the selected date range, or finished after it, are left out.">Avg. resolution (hr:mm:sec)</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200" title="Time from being assigned a ticket until first picking it up (moving it to In Progress, or resolving/routing it straight from Open), excluding pause time and time in other queues -- averaged over the same tickets as Avg. resolution (tickets assigned before the selected date range, or finished after it, are left out)">Avg. response time (hr:mm:sec)</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Stale</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Missing details</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Overdue</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Screenshot %</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">Closing comment %</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">RCA/Fix %</th>
                  <th className="sticky top-0 z-[2] bg-gray-50 px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide border-b border-gray-200">{isEntSmb ? 'Overall Score' : 'Hygiene score'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {people.map((p) => (
                  <tr key={p.email} className="hover:bg-gray-50 transition-colors cursor-pointer" onClick={() => setPerson(p.email)}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[11px] font-bold flex-shrink-0">
                          {(p.name || '?').charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <p className="text-[13px] font-medium text-gray-800">{p.name}</p>
                          <p data-hj-suppress className="text-[11px] text-gray-400">{p.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      <button onClick={(e) => { e.stopPropagation(); openDrill('all', p.email, `All tickets — ${p.name}`); }} className="hover:underline">{p.total}</button>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      <button onClick={(e) => { e.stopPropagation(); openDrill('resolved', p.email, `Resolved tickets — ${p.name}`); }} className="hover:underline text-blue-600">{p.resolved}</button>{' '}
                      <span className="text-gray-400">({pct(p.resolved, p.total)})</span>
                    </td>
                    <td className={`px-4 py-3 text-[13px] ${p.rbBreached > 0 ? 'text-red-600' : 'text-gray-700'}`}>
                      <button onClick={(e) => { e.stopPropagation(); openDrill('rb', p.email, `Resolution SLA breached — ${p.name}`); }} className="hover:underline">{p.rbBreached} / {p.rbTracked}</button>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      {p.avgResolutionHours === null ? '—' : (
                        <button onClick={(e) => { e.stopPropagation(); openDrill('hasResolutionTime', p.email, `Tickets with a recorded resolution time — ${p.name}`); }} className="hover:underline">{formatHms(p.avgResolutionHours)}</button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      {p.avgResponseTimeHours === null || p.avgResponseTimeHours === undefined ? '—' : formatHms(p.avgResponseTimeHours)}
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      <button onClick={(e) => { e.stopPropagation(); openDrill('stale', p.email, `Stale tickets — ${p.name}`); }} className="hover:underline">{p.stale}</button>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      <button onClick={(e) => { e.stopPropagation(); openDrill('missing', p.email, `Missing details — ${p.name}`); }} className="hover:underline">{p.missing}</button>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-red-600">
                      <button onClick={(e) => { e.stopPropagation(); openDrill('overdue', p.email, `Overdue tickets — ${p.name}`); }} className="hover:underline">{p.overdue}</button>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      {p.screenshotPct === null ? '—' : (
                        <button onClick={(e) => { e.stopPropagation(); openDrill('noScreenshot', p.email, `Closed without a screenshot — ${p.name}`); }} className="hover:underline">{p.screenshotPct}%</button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      {p.closingCommentPct === null ? '—' : (
                        <button onClick={(e) => { e.stopPropagation(); openDrill('noComment', p.email, `Closed without a proper closing comment — ${p.name}`); }} className="hover:underline">{p.closingCommentPct}%</button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[13px] text-gray-700">
                      {p.rcaFixPct === null ? '—' : (
                        <button onClick={(e) => { e.stopPropagation(); openDrill('noRcaFix', p.email, `Closed without RCA / Fix Description — ${p.name}`); }} className="hover:underline">{p.rcaFixPct}%</button>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {isEntSmb ? (
                        <span title={factorTooltip(p.factors)} className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11.5px] font-semibold ${SCORE_TIER_STYLE[p.colorTier || '']}`}>
                          {p.overallScore100 === null ? 'N.A.' : `${p.overallScore100}/100`} · {p.ratingText}
                        </span>
                      ) : (
                        <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11.5px] font-semibold ${GRADE_STYLE[p.grade]}`}>
                          {p.hygieneScore} · {GRADE_LABEL[p.grade]}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Ticket table — Section 4.12 */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-gray-700">Tickets</h3>
          <span className="text-[12px] text-gray-400">Showing {tickets.length} of {totalMatched}{totalMatched > tickets.length ? ' (capped)' : ''}</span>
        </div>
        {tickets.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Users size={36} className="text-gray-200 mb-3" />
            <p className="text-[14px] font-medium text-gray-400">No tickets in this range</p>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
            <table className="w-full text-[13px] whitespace-nowrap">
              <thead>
                <tr>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Ticket</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Board</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Assignee</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Reporter</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Status</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Summary</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Created</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Updated</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Resolved</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200" title="Time from assignment until first picked up (In Progress, or resolved/routed straight from Open), excluding pause time">Response time (hr:mm:sec)</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200" title="Time this ticket stood with its owner in this queue, excluding SLA pause statuses (the per-ticket value behind Avg. resolution)">Resolution (hr:mm:sec)</th>
                  <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Resolution SLA breached</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => (
                  <tr key={t.key} className="hover:bg-gray-50">
                    <td className="px-3 py-1.5 border-b border-gray-100 font-semibold text-blue-600">
                      <Link href={`/issues/${t.key}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{t.key}</Link>
                    </td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.project}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">
                      {t.matchedViaPersonHistory && person ? (
                        <>
                          {people.find((p) => p.email === person)?.name || 'selected person'}
                          {t.assignee && (
                            <span title={`Currently assigned to ${t.assignee} — shown here as the primary name because ${people.find((p) => p.email === person)?.name || 'the selected person'} held it in this department before it moved on (same owner Filters shows)`} className="ml-1.5 text-[10.5px] text-gray-400">
                              (now: {t.assignee})
                            </span>
                          )}
                        </>
                      ) : t.teamWorkerName ? (
                        <>
                          {t.teamWorkerName}
                          {t.assignee && (
                            <span title={`Currently assigned to ${t.assignee} — shown here as the primary name because ${t.teamWorkerName} held it in this department before it moved on (same owner Filters shows)`} className="ml-1.5 text-[10.5px] text-gray-400">
                              (now: {t.assignee})
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          {t.assignee}
                          {t.assigneeOutsideRoster && (
                            <span title="Not on this team's roster — this ticket matched via historical work in this department" className="ml-1.5 text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded">outside roster</span>
                          )}
                        </>
                      )}
                    </td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">{t.reporter}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">{t.status}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-800 max-w-[360px] truncate" title={t.summary}>{t.summary}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{fmtDate(t.created)}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{fmtDate(t.updated)}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.resolved ? fmtDate(t.resolved) : '—'}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.responseTimeHours === null || t.responseTimeHours === undefined ? '—' : formatHms(t.responseTimeHours)}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.resolutionHours === null || t.resolutionHours === undefined ? '—' : formatHms(t.resolutionHours)}</td>
                    <td className="px-3 py-1.5 border-b border-gray-100">
                      {t.rb === true && <span className="font-semibold text-red-600">Yes</span>}
                      {t.rb === false && <span className="font-medium text-green-600">No</span>}
                      {t.rb === null && <span className="text-gray-400">N/A</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {drillDown && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setDrillDown(null)}>
          <div className="bg-white rounded-xl w-full max-w-5xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
              <div>
                <h3 className="text-[14px] font-semibold text-gray-700">{drillDown.label}</h3>
                <p className="text-[12px] text-gray-400 mt-0.5">
                  Showing {drillTickets.length} of {drillTotal}{drillTotal > drillTickets.length ? ' (capped)' : ''}
                </p>
              </div>
              <button onClick={() => setDrillDown(null)} className="text-gray-400 hover:text-gray-600">
                <X size={18} />
              </button>
            </div>
            {drillSegmentable && (
              <div className="px-6 pt-3 border-b border-gray-100 flex-shrink-0 flex gap-1">
                {(['internal', 'external'] as const).map((seg) => (
                  <button key={seg} onClick={() => setDrillSegment(seg)}
                    className={`px-3 py-2 text-[12.5px] border-b-2 transition-colors capitalize ${drillSegment === seg ? 'border-blue-600 text-blue-600 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                    {seg}
                  </button>
                ))}
              </div>
            )}
            <div className="overflow-auto flex-1">
              {drillLoading ? (
                <div className="flex items-center justify-center py-20">
                  <div className="w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
                </div>
              ) : drillError ? (
                <div className="flex flex-col items-center justify-center py-16 text-center px-6">
                  <AlertTriangle size={28} className="text-red-400 mb-3" />
                  <p className="text-[13px] font-semibold text-red-600">Couldn't load these tickets</p>
                  <p className="text-[12px] text-gray-400 mt-1">{drillError}</p>
                </div>
              ) : drillTickets.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <Users size={36} className="text-gray-200 mb-3" />
                  <p className="text-[14px] font-medium text-gray-400">No tickets match</p>
                </div>
              ) : (
                <table className="w-full text-[13px] whitespace-nowrap">
                  <thead>
                    <tr>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Ticket</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Board</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Assignee</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Status</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Summary</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Created</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Updated</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Resolved</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200" title="Time from assignment until first picked up (In Progress, or resolved/routed straight from Open), excluding pause time">Response time (hr:mm:sec)</th>
                      <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200" title="Time this ticket stood with its owner in this queue, excluding SLA pause statuses (the per-ticket value behind Avg. resolution)">Resolution (hr:mm:sec)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drillTickets.map((t) => (
                      <tr key={t.key} className="hover:bg-gray-50">
                        <td className="px-3 py-1.5 border-b border-gray-100 font-semibold text-blue-600">
                      <Link href={`/issues/${t.key}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{t.key}</Link>
                    </td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.project}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">
                          {t.matchedViaPersonHistory && drillDown?.person ? (
                            <>
                              {people.find((p) => p.email === drillDown.person)?.name || 'selected person'}
                              {t.assignee && (
                                <span title={`Currently assigned to ${t.assignee} — shown here as the primary name because ${people.find((p) => p.email === drillDown.person)?.name || 'the selected person'} held it in this department before it moved on (same owner Filters shows)`} className="ml-1.5 text-[10.5px] text-gray-400">
                                  (now: {t.assignee})
                                </span>
                              )}
                            </>
                          ) : t.teamWorkerName ? (
                            <>
                              {t.teamWorkerName}
                              {t.assignee && (
                                <span title={`Currently assigned to ${t.assignee} — shown here as the primary name because ${t.teamWorkerName} held it in this department before it moved on (same owner Filters shows)`} className="ml-1.5 text-[10.5px] text-gray-400">
                                  (now: {t.assignee})
                                </span>
                              )}
                            </>
                          ) : (
                            <>
                              {t.assignee}
                              {t.assigneeOutsideRoster && (
                                <span title="Not on this team's roster — this ticket matched via historical work in this department" className="ml-1.5 text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded">outside roster</span>
                              )}
                            </>
                          )}
                        </td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">{t.status}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-800 max-w-[360px] truncate" title={t.summary}>{t.summary}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{fmtDate(t.created)}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{fmtDate(t.updated)}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.resolved ? fmtDate(t.resolved) : '—'}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.responseTimeHours === null || t.responseTimeHours === undefined ? '—' : formatHms(t.responseTimeHours)}</td>
                        <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.resolutionHours === null || t.resolutionHours === undefined ? '—' : formatHms(t.resolutionHours)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function MbrPage() {
  const user = useStore((s) => s.user);
  const isPrivileged = PRIVILEGED_ROLES.includes(user?.role || '') || !!(user as any)?.canViewMbr;

  const [topTab, setTopTab] = useState<TopTab>('department');
  const [allDepartments, setAllDepartments] = useState<string[]>([]);
  const [department, setDepartment] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [staleDays, setStaleDays] = useState(7);
  const [departments, setDepartments] = useState<DeptRow[]>([]);
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [tickets, setTickets] = useState<any[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<DownloadNotice>(null);
  const [downloading, setDownloading] = useState(false);
  const [sortKey, setSortKey] = useState<keyof PersonRow>('hygieneScore');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  // Same stale-response guard as TeamTab's mainFetchIdRef -- see its comment.
  const deptFetchIdRef = useRef(0);

  // Previously redirected non-privileged users straight to /dashboard with
  // no explanation -- now shows a locked screen with a Request Access
  // button instead (see AccessGate / access_requests), same treatment as
  // Reports and Test Repository.

  // Fetch the full department list once, unfiltered, to populate the selector
  useEffect(() => {
    if (!isPrivileged) return;
    api.getMbrData().then((d) => setAllDepartments(d.departments.map((r) => r.dept))).catch(() => {});
  }, [isPrivileged]);

  useEffect(() => {
    if (!isPrivileged || topTab !== 'department') return;
    const requestId = ++deptFetchIdRef.current;
    setLoading(true);
    setError(null);
    api.getMbrData(department || undefined, dateFrom || undefined, dateTo || undefined, staleDays)
      .then((d) => {
        if (requestId !== deptFetchIdRef.current) return;
        setDepartments(d.departments); setPeople(d.people); setTickets(d.tickets); setTotalMatched(d.totalMatched);
      })
      .catch((err) => {
        if (requestId !== deptFetchIdRef.current) return;
        setDepartments([]); setPeople([]); setTickets([]); setTotalMatched(0); setError(err?.message || 'Failed to load MBR data');
      })
      .finally(() => { if (requestId === deptFetchIdRef.current) setLoading(false); });
  }, [isPrivileged, topTab, department, dateFrom, dateTo, staleDays]);

  const toggleSort = useCallback((key: keyof PersonRow) => {
    setSortKey((prevKey) => {
      if (prevKey === key) { setSortDir((d) => (d === 'desc' ? 'asc' : 'desc')); return prevKey; }
      setSortDir('desc');
      return key;
    });
  }, []);

  if (!user) return null;
  if (!isPrivileged) return <AccessGate section="mbr" />;

  const totals = departments.reduce(
    (acc, d) => ({
      open: acc.open + d.open,
      unassigned: acc.unassigned + d.unassigned,
      old30: acc.old30 + d.old30,
      overdue: acc.overdue + d.overdue,
      slaBreached: acc.slaBreached + d.slaBreached,
    }),
    { open: 0, unassigned: 0, old30: 0, overdue: 0, slaBreached: 0 },
  );

  const sortedPeople = [...people].sort((a, b) => {
    const av = a[sortKey], bv = b[sortKey];
    const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const SortTh = ({ label, k }: { label: string; k: keyof PersonRow }) => (
    <th
      onClick={() => toggleSort(k)}
      className="px-4 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide cursor-pointer select-none hover:text-gray-700"
    >
      <span className="flex items-center gap-1">
        {label}
        {sortKey === k && (sortDir === 'asc' ? <ChevronUp size={11} /> : <ChevronDown size={11} />)}
      </span>
    </th>
  );

  return (
    <div className="flex flex-col h-full min-h-0 overflow-auto bg-gray-50">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 px-8 py-4 flex items-center justify-between flex-shrink-0">
        <h1 className="text-xl font-bold flex items-center gap-2 text-gray-800"><BarChart2 size={20} /> MBR</h1>
        {topTab === 'department' && (
          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 w-56"
          >
            <option value="">All Departments</option>
            {allDepartments.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        )}
      </div>

      {/* Top-level tabs */}
      <div className="bg-white border-b border-gray-200 px-8 flex-shrink-0">
        <div className="flex gap-1">
          {TOP_TABS.map((t) => (
            <button key={t.id} onClick={() => setTopTab(t.id)}
              className={`px-4 py-3 text-[13px] border-b-2 transition-colors ${topTab === t.id ? 'border-blue-600 text-blue-600 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-auto px-8 py-6">
        {/* Shared date range bar */}
        <div className="bg-white rounded-xl border border-gray-200 px-5 py-4 mb-5 flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2 text-[13px] font-medium text-gray-600">
            <Calendar size={15} className="text-gray-400" />
            Filter by Date Range
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[12px] text-gray-400 font-medium">From</label>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-[12.5px] text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[12px] text-gray-400 font-medium">To</label>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-[12.5px] text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[12px] text-gray-400 font-medium">Stale threshold</label>
            <select value={staleDays} onChange={(e) => setStaleDays(Number(e.target.value))}
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-[12.5px] text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500">
              <option value={3}>3 days</option>
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
            </select>
          </div>
          {(dateFrom || dateTo) && (
            <button onClick={() => { setDateFrom(''); setDateTo(''); }}
              className="flex items-center gap-1 px-2.5 py-1.5 text-[12px] text-red-500 border border-red-200 rounded-lg hover:bg-red-50 transition-colors">
              <X size={11} /> Clear
            </button>
          )}
        </div>

        {topTab === 'department' && downloadNotice && (
          <div className="mb-4"><DownloadNoticeBanner notice={downloadNotice} onClose={() => setDownloadNotice(null)} /></div>
        )}
        {topTab !== 'department' ? (
          <TeamTab team={topTab} dateFrom={dateFrom} dateTo={dateTo} staleDays={staleDays} />
        ) : loading ? (
          <div className="bg-white rounded-xl border border-gray-200 flex items-center justify-center py-20">
            <div className="w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
          </div>
        ) : error ? (
          <div className="bg-red-50 border border-red-200 rounded-xl p-5 flex items-start gap-3">
            <AlertTriangle size={20} className="text-red-500 flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-[13px] font-semibold text-red-700">Couldn't load this tab's data</p>
              <p className="text-[12.5px] text-red-600 mt-0.5">{error}</p>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* KPI cards — Section 1 (backlog) + Section 2 (SLA) */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              <Card label="Total open" value={totals.open} icon={<Users size={22} />} />
              <Card label="Unassigned" value={totals.unassigned} icon={<UserX size={22} />} tone={totals.open > 0 && totals.unassigned / totals.open > 0.3 ? 'warn' : undefined} />
              <Card label="Old (> 30 days)" value={totals.old30} icon={<Clock size={22} />} tone="warn" />
              <Card label="Overdue" value={totals.overdue} icon={<AlertTriangle size={22} />} tone="bad" />
              <Card label="SLA breached" value={totals.slaBreached} icon={<AlertTriangle size={22} />} tone="bad" />
            </div>

            {/* By-department breakdown — only meaningful in the "All Departments" view */}
            {!department && departments.length > 0 && (
              <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-100">
                  <h3 className="text-[14px] font-semibold text-gray-700">By department</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Department</th>
                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Open</th>
                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Unassigned</th>
                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Old (&gt;30d)</th>
                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Overdue</th>
                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wide">SLA breached</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {departments.map((d) => (
                        <tr key={d.dept} className="hover:bg-gray-50 transition-colors cursor-pointer" onClick={() => setDepartment(d.dept)}>
                          <td className="px-5 py-3 text-[13px] font-medium text-gray-800">{d.dept}</td>
                          <td className="px-5 py-3 text-[13px] text-gray-700">{d.open}</td>
                          <td className="px-5 py-3 text-[13px] text-gray-700">{d.unassigned}</td>
                          <td className="px-5 py-3 text-[13px] text-amber-600">{d.old30}</td>
                          <td className="px-5 py-3 text-[13px] text-red-600">{d.overdue}</td>
                          <td className="px-5 py-3 text-[13px] text-red-600">{d.slaBreached}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Per-person hygiene — Section 5 */}
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="px-6 py-4 border-b border-gray-100 flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-gray-700">Per-person hygiene</h3>
                  <p className="text-[12px] text-gray-400 mt-0.5">
                    Score starts at 100 and is docked for stale open tickets, missing priority/labels/due date, overdue tickets,
                    tickets resolved without a proper closed status, and closed tickets with no image attachment.
                  </p>
                </div>
                {sortedPeople.length > 0 && (
                  <DownloadButton
                    label="Download tickets"
                    busy={downloading}
                    onClick={async () => {
                      // Ticket-level detail, not just the per-person totals — one row
                      // per ticket so a person's count can be traced back to exactly
                      // which tickets make it up. The on-screen `tickets` state is
                      // capped (5000 server-side) for rendering performance, so a
                      // person whose tickets sort past that cap would silently be
                      // missing from an export built off it — this fetches its own
                      // copy with export=1, which lifts that cap instead.
                      setDownloading(true);
                      setDownloadNotice(null);
                      try {
                        const d = await api.getMbrData(department || undefined, dateFrom || undefined, dateTo || undefined, staleDays, true);
                        const emailByName = new Map(people.map((p) => [p.name.toLowerCase(), p.email] as const));
                        const rows = [...d.tickets]
                          .sort((a, b) => (a.assignee || '').localeCompare(b.assignee || '') || new Date(b.created).getTime() - new Date(a.created).getTime())
                          .map((t) => [
                            t.assignee || 'Unassigned',
                            emailByName.get((t.assignee || '').toLowerCase()) || '',
                            t.dept, t.key, t.project, t.status, t.summary, t.reporter,
                            fmtDateTime(t.created),
                            fmtDateTime(t.updated),
                            fmtDateTime(t.resolved),
                            t.slaBreached ? 'Yes' : 'No',
                          ]);
                        downloadCsv(
                          `mbr-tickets-by-person-${new Date().toISOString().slice(0, 10)}.csv`,
                          ['Assignee', 'Assignee Email', 'Department', 'Ticket', 'Board', 'Status', 'Summary', 'Reporter', 'Created', 'Updated', 'Resolved', 'SLA Breached'],
                          rows,
                        );
                        if (d.totalMatched > d.tickets.length) {
                          setDownloadNotice({ tone: 'warn', text: `Exported ${d.tickets.length.toLocaleString()} of ${d.totalMatched.toLocaleString()} matching tickets. Narrow the date range or pick a department to export everything.` });
                        }
                      } catch (err: any) {
                        setDownloadNotice({ tone: 'error', text: err?.message || 'Download failed. Please try again.' });
                      } finally {
                        setDownloading(false);
                      }
                    }}
                  />
                )}
              </div>
              {sortedPeople.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <Users size={36} className="text-gray-200 mb-3" />
                  <p className="text-[14px] font-medium text-gray-400">No tracked tickets for this selection</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <SortTh label="Assignee" k="name" />
                        {!department && <SortTh label="Department" k="dept" />}
                        <SortTh label="Open" k="openCount" />
                        <SortTh label="Stale" k="stale" />
                        <SortTh label="Missing details" k="missing" />
                        <SortTh label="Overdue" k="overdue" />
                        <SortTh label="Closed" k="closed" />
                        <SortTh label="Resolved w/o closure" k="noClosure" />
                        <SortTh label="Screenshot %" k="screenshotPct" />
                        <SortTh label="Hygiene score" k="hygieneScore" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {sortedPeople.map((p) => (
                        <tr key={`${p.dept}-${p.assigneeId}`} className="hover:bg-gray-50 transition-colors">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div className="w-7 h-7 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[11px] font-bold flex-shrink-0">
                                {(p.name || '?').charAt(0).toUpperCase()}
                              </div>
                              <div>
                                <p className="text-[13px] font-medium text-gray-800">{p.name}</p>
                                <p data-hj-suppress className="text-[11px] text-gray-400">{p.email}</p>
                              </div>
                            </div>
                          </td>
                          {!department && <td className="px-4 py-3 text-[12.5px] text-gray-500">{p.dept}</td>}
                          <td className="px-4 py-3 text-[13px] text-gray-700">{p.openCount}</td>
                          <td className="px-4 py-3 text-[13px] text-gray-700">{p.stale}</td>
                          <td className="px-4 py-3 text-[13px] text-gray-700">{p.missing}</td>
                          <td className="px-4 py-3 text-[13px] text-red-600">{p.overdue}</td>
                          <td className="px-4 py-3 text-[13px] text-gray-700">{p.closed}</td>
                          <td className="px-4 py-3 text-[13px] text-gray-700">{p.noClosure}</td>
                          <td className="px-4 py-3 text-[13px] text-gray-700">{p.screenshotPct === null ? '—' : `${p.screenshotPct}%`}</td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11.5px] font-semibold ${GRADE_STYLE[p.grade]}`}>
                              {p.hygieneScore} · {GRADE_LABEL[p.grade]}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Tickets — the actual ticket-level detail behind the KPI/hygiene aggregates above */}
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                <h3 className="text-[14px] font-semibold text-gray-700">Tickets</h3>
                <span className="text-[12px] text-gray-400">Showing {tickets.length} of {totalMatched}{totalMatched > tickets.length ? ' (capped)' : ''}</span>
              </div>
              {tickets.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <Users size={36} className="text-gray-200 mb-3" />
                  <p className="text-[14px] font-medium text-gray-400">No tickets in this range</p>
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
                  <table className="w-full text-[13px] whitespace-nowrap">
                    <thead>
                      <tr>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Ticket</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Board</th>
                        {!department && <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Department</th>}
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Assignee</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Reporter</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Status</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Summary</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Created</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Updated</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">Resolved</th>
                        <th className="sticky top-0 z-[2] text-left px-3 py-2 bg-gray-50 font-semibold text-gray-500 uppercase text-[11px] tracking-wide border-b border-gray-200">SLA breached</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tickets.map((t) => (
                        <tr key={t.key} className="hover:bg-gray-50">
                          <td className="px-3 py-1.5 border-b border-gray-100 font-semibold text-blue-600">
                      <Link href={`/issues/${t.key}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{t.key}</Link>
                    </td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.project}</td>
                          {!department && <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.dept}</td>}
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">{t.assignee}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">{t.reporter}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-600">{t.status}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-800 max-w-[360px] truncate" title={t.summary}>{t.summary}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{fmtDate(t.created)}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{fmtDate(t.updated)}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100 text-gray-500">{t.resolved ? fmtDate(t.resolved) : '—'}</td>
                          <td className="px-3 py-1.5 border-b border-gray-100">
                            {t.slaBreached ? <span className="font-semibold text-red-600">Yes</span> : <span className="font-medium text-green-600">No</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
