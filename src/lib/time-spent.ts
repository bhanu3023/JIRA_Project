// Worklog "Time spent" entry, shared by the ticket worklog form, the
// ticket's worklog-required gate, and the Worklog page's activity modal.
// Accepts Jira-style durations like "2h 30m" / "1d 4h" / "45m" (1d = 8h,
// 1w = 5d, Jira's own defaults). A bare number with no unit (e.g. "30") is
// treated as MINUTES -- by explicit request, the default unit is minutes,
// not hours. Returns total minutes, or null if nothing valid was entered.
const TIME_SPENT_RE = /(\d+(?:\.\d+)?)\s*(w|d|h|m)/gi;
const UNIT_MINUTES: Record<string, number> = { w: 5 * 8 * 60, d: 8 * 60, h: 60, m: 1 };

export function parseTimeSpent(input: string): number | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const minutes = Math.round(parseFloat(trimmed));
    return minutes > 0 ? minutes : null;
  }
  let totalMinutes = 0;
  let matched = false;
  let m: RegExpExecArray | null;
  TIME_SPENT_RE.lastIndex = 0;
  while ((m = TIME_SPENT_RE.exec(trimmed))) {
    matched = true;
    totalMinutes += parseFloat(m[1]) * UNIT_MINUTES[m[2]];
  }
  if (!matched || totalMinutes <= 0) return null;
  return Math.round(totalMinutes);
}

// ── Worklog date ("Date" picker on a ticket's Log work form) ────────────────
// The picker yields a bare "YYYY-MM-DD". Sent as-is, the server stored it as
// midnight UTC -- which displays as 5:30 AM in IST, on every entry, whatever
// time the work was actually logged. And the picker's default came from
// toISOString(), the UTC date, so between 00:00 and 05:30 IST it defaulted
// to yesterday.

const pad2 = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** Today in the browser's own timezone, as the date picker's "YYYY-MM-DD". */
export function todayLocalDate(): string {
  return localDay(new Date());
}

/** The picked work date as a full timestamp: right now if it's today,
 *  otherwise local noon that day (a back-dated entry has no real time). */
export function workDateToIso(date: string): string {
  if (!date || date === todayLocalDate()) return new Date().toISOString();
  return new Date(`${date}T12:00:00`).toISOString();
}

/** When to show for a worklog entry: the moment it was logged when that was
 *  on its work date (this also corrects entries saved at midnight UTC
 *  before the fix above), otherwise just the work date it was logged for. */
export function formatWorklogWhen(workDate: string | null | undefined, createdAt: string | null | undefined, formatDateTime: (d: string) => string): string {
  if (!workDate) return createdAt ? formatDateTime(createdAt) : '—';
  const work = new Date(workDate);
  if (isNaN(work.getTime())) return '—';
  const created = createdAt ? new Date(createdAt) : null;
  if (created && !isNaN(created.getTime()) && localDay(created) === localDay(work)) return formatDateTime(createdAt!);
  return work.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }).replace(/ /g, '/');
}

export const TIME_SPENT_PLACEHOLDER = 'Minutes, e.g. 30 or 1h 15m';
export const TIME_SPENT_HINT = 'A plain number is minutes. You can also use w, d, h, m: e.g. 45, 1h 30m, 1d';
