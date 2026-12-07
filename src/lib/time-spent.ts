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

export const TIME_SPENT_PLACEHOLDER = 'Minutes, e.g. 30 or 1h 15m';
export const TIME_SPENT_HINT = 'A plain number is minutes. You can also use w, d, h, m: e.g. 45, 1h 30m, 1d';
