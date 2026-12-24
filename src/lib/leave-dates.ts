// Works out WHICH days a leave mail is about, from the mail's own words,
// without an AI model. Used by the worklog digest (getLeavesForDigest in
// jira-pg-api.ts) so a mail sent on the 23rd saying "leave on December 30
// and 31" marks the 30th and 31st -- not the 23rd, the day it arrived.
//
// Understands, in IST:
//  - "December 30 and 31, 2026", "Dec 30-31", "December 30 to January 2"
//  - "30th and 31st December", "24th-26th Dec", "2nd of January 2027"
//  - "30/12/2026", "30-12-2026", "30.12.26", "2026-12-30"
//  - "on Monday", "this Friday", "next Tuesday"
//  - only when no date like the above is given: "today", "tomorrow",
//    "day after tomorrow", "yesterday"
// A year left out is the one that puts the date nearest the received date.
// Dates after "back on" / "joining on" / "resume on" are return dates, not
// leave days, and are skipped. Each date is tagged by the nearest phrase
// before it: "leave for" / "comp-off on" / "avail ... on" = a leave day,
// "worked on" / "work on" (or "which I did" after it) = a day worked, which
// is never leave. When some dates are leave days, untagged ones are ignored.

const DAY_MS = 24 * 3600_000;
const IST_OFFSET_MS = 330 * 60 * 1000;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
// A day of the month, optionally "30th"; never "1st half" (that's a half day).
const DAY = '(?:3[01]|[12]\\d|0?[1-9])(?:st|nd|rd|th)?(?!\\s*half)(?![\\d:])';
const SEP = '\\s*(?:,|and|&|to|till|until|through|thru|-|–|—)\\s*';
const RANGE_SEP_RE = /^\s*(?:to|till|until|through|thru|-|–|—)\s*$/i;
const DAY_LIST = `${DAY}(?:${SEP}${DAY})*`;
const YEAR = '(?:\\s*,?\\s*(\\d{4}))?';

// What a date is about, from the nearest phrase before it: time off
// ("leave for", "comp-off on", "avail ... on") or a day worked ("worked on",
// "work on"). "which I did" right after a date also marks it as worked
// ("...work on my comp-off day, December 21, which I did").
const LEAVE_WORD_RE = /\b(leave|off|comp[\s-]?off|compensatory|avail(?:ing)?|absent|absence|holiday|vacation|away|ooo|out of office|not available|unavailable|sick)\b/gi;
const WORK_WORD_RE = /\b(work(?:ed|ing)?\s+(?:on|that day|this day)|worked)\b/gi;
const WORKED_AFTER_RE = /^[\s,)(]*(?:\(?[^.()]{0,25}\)?\s*,?\s*)?(?:which|that|as)\s+i\s+(?:did|have done|worked)\b/i;
const CONTEXT_CHARS = 60;

function lastIndexOf(re: RegExp, s: string): number {
  let idx = -1;
  for (const m of s.matchAll(re)) idx = m.index! + m[0].length;
  return idx;
}

/** 'leave', 'worked' or 'neutral', from the text around a date. */
function tagMention(text: string, m: { start: number; end: number }): 'leave' | 'worked' | 'neutral' {
  if (WORKED_AFTER_RE.test(text.slice(m.end, m.end + 50))) return 'worked';
  const before = text.slice(Math.max(0, m.start - CONTEXT_CHARS), m.start);
  const leaveAt = lastIndexOf(LEAVE_WORD_RE, before);
  const workAt = lastIndexOf(WORK_WORD_RE, before);
  if (workAt < 0 && leaveAt < 0) return 'neutral';
  return workAt > leaveAt ? 'worked' : 'leave';
}

// Words just before a date that make it a return date, not a leave day.
const RETURN_BEFORE_RE = /(back|join(?:ing)?(?: back)?|resum(?:e|ing)(?: work)?|report(?:ing)?(?: back)?|return(?:ing)?|available (?:again )?from|available)\s*(?:to (?:the )?office\s*)?(?:on|from|by)?\s*(?:the\s*)?$/i;

type Mention = { start: number; end: number; dates: string[]; single: boolean };

function pad(n: number) { return String(n).padStart(2, '0'); }
function ymd(y: number, m: number, d: number) { return `${y}-${pad(m)}-${pad(d)}`; }
function utcDay(s: string) { return Date.parse(`${s}T00:00:00Z`); }
function addDays(s: string, n: number) { return new Date(utcDay(s) + n * DAY_MS).toISOString().slice(0, 10); }
function validDate(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** IST calendar day of an instant, "YYYY-MM-DD". */
export function istDay(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Picks the year for a day/month with no year: nearest to the received day. */
function withYear(m: number, d: number, year: number | null, received: string): string | null {
  if (year) return validDate(year, m, d) ? ymd(year, m, d) : null;
  const ry = Number(received.slice(0, 4));
  let best: string | null = null;
  let bestDist = Infinity;
  for (const y of [ry - 1, ry, ry + 1]) {
    if (!validDate(y, m, d)) continue;
    const s = ymd(y, m, d);
    // Leave is usually announced ahead, so weigh past dates as twice as far.
    const diff = (utcDay(s) - utcDay(received)) / DAY_MS;
    const dist = diff < 0 ? -diff * 2 : diff;
    if (dist < bestDist) { bestDist = dist; best = s; }
  }
  return best;
}

function dayNum(tok: string) { return parseInt(tok, 10); }

/** Splits "30 and 31" / "24th-26th" into days; a two-day "x to y" is a range. */
function expandDays(list: string): { days: number[]; range: boolean } {
  const days = (list.match(new RegExp(DAY, 'gi')) || []).map(dayNum);
  const range = days.length === 2 && new RegExp(`^\\s*${DAY}\\s*(?:to|till|until|through|thru|-|–|—)\\s*${DAY}\\s*$`, 'i').test(list);
  return { days, range };
}

function fillRange(a: string, b: string): string[] {
  const out: string[] = [];
  if (utcDay(b) < utcDay(a) || (utcDay(b) - utcDay(a)) / DAY_MS > 31) return [a, b];
  for (let s = a; utcDay(s) <= utcDay(b); s = addDays(s, 1)) out.push(s);
  return out;
}

function monthDayMentions(text: string, received: string): Mention[] {
  const out: Mention[] = [];
  const build = (m: number, list: string, yearStr: string | undefined, start: number, end: number) => {
    const year = yearStr ? Number(yearStr) : null;
    const { days, range } = expandDays(list);
    const dates = days.map((d) => withYear(m, d, year, received)).filter((x): x is string => !!x);
    if (!dates.length) return;
    out.push({ start, end, dates: range && dates.length === 2 ? fillRange(dates[0], dates[1]) : dates, single: days.length === 1 });
  };
  // "December 30 and 31, 2026"
  for (const mm of text.matchAll(new RegExp(`\\b(${MONTH})\\.?\\s+(${DAY_LIST})${YEAR}`, 'gi'))) {
    build(MONTHS[mm[1].toLowerCase()], mm[2], mm[3], mm.index!, mm.index! + mm[0].length);
  }
  // "30th and 31st December 2026", "2nd of January"
  for (const mm of text.matchAll(new RegExp(`\\b(${DAY_LIST})\\s+(?:of\\s+)?(${MONTH})\\b\\.?${YEAR}`, 'gi'))) {
    const start = mm.index!;
    if (out.some((o) => start < o.end && o.start < start + mm[0].length)) continue; // already read month-first
    build(MONTHS[mm[2].toLowerCase()], mm[1], mm[3], start, start + mm[0].length);
  }
  return out;
}

function numericMentions(text: string, received: string): Mention[] {
  const out: Mention[] = [];
  // 2026-12-30
  for (const mm of text.matchAll(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/g)) {
    const [y, m, d] = [Number(mm[1]), Number(mm[2]), Number(mm[3])];
    if (validDate(y, m, d)) out.push({ start: mm.index!, end: mm.index! + mm[0].length, dates: [ymd(y, m, d)], single: true });
  }
  // 30/12/2026, 30-12-26, 30.12.2026 -- day first (India)
  for (const mm of text.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g)) {
    const [d, m] = [Number(mm[1]), Number(mm[2])];
    let y = Number(mm[3]);
    if (y < 100) y += 2000;
    if (validDate(y, m, d)) out.push({ start: mm.index!, end: mm.index! + mm[0].length, dates: [ymd(y, m, d)], single: true });
  }
  return out;
}

function weekdayMentions(text: string, received: string): Mention[] {
  const out: Mention[] = [];
  const recvDow = new Date(utcDay(received)).getUTCDay();
  for (const mm of text.matchAll(/\b(on|this|next|coming)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi)) {
    const dow = WEEKDAYS.indexOf(mm[2].toLowerCase());
    let ahead = (dow - recvDow + 7) % 7;
    if (ahead === 0) ahead = mm[1].toLowerCase() === 'on' || mm[1].toLowerCase() === 'this' ? 0 : 7;
    out.push({ start: mm.index!, end: mm.index! + mm[0].length, dates: [addDays(received, ahead)], single: true });
  }
  return out;
}

/** The leave days a mail names, or [] when it names none. */
export function extractExplicitLeaveDates(text: string, receivedAt: Date): { dates: string[]; onlyWorked: boolean } {
  const received = istDay(receivedAt);
  const mentions = [
    ...monthDayMentions(text, received),
    ...numericMentions(text, received),
    ...weekdayMentions(text, received),
  ].sort((a, b) => a.start - b.start)
    // "back on January 2" -- a return date, not leave.
    .filter((m) => !RETURN_BEFORE_RE.test(text.slice(Math.max(0, m.start - 40), m.start)));

  // Days worked are never leave. If some dates are clearly about time off,
  // only those count (so "December 30: X will be my backup" adds nothing);
  // otherwise the untagged ones do.
  const tags = mentions.map((m) => tagMention(text, m));
  const anyLeave = tags.includes('leave');
  const kept = new Set(mentions.filter((_, i) => tags[i] === 'leave' || (!anyLeave && tags[i] === 'neutral')));

  const dates = new Set<string>();
  let prev: Mention | null = null;
  for (const m of mentions) {
    if (!kept.has(m)) { prev = null; continue; }
    // "December 30 to January 2": two single dates joined by "to" is a range.
    if (prev && prev.single && m.single && RANGE_SEP_RE.test(text.slice(prev.end, m.start))) {
      for (const d of fillRange(prev.dates[0], m.dates[0])) dates.add(d);
    } else {
      for (const d of m.dates) dates.add(d);
    }
    prev = m;
  }
  // Ignore dates far from the mail (an old reference, a typo).
  const r = utcDay(received);
  const out = [...dates]
    .filter((d) => { const diff = (utcDay(d) - r) / DAY_MS; return diff >= -7 && diff <= 120; })
    .sort();
  return { dates: out, onlyWorked: mentions.length > 0 && tags.every((t) => t === 'worked') };
}

/** Leave days for a mail: the dates it names; else today/tomorrow/yesterday
 *  words; else the day it was received. */
export function leaveDatesFromMail(text: string, receivedAt: Date): { dates: string[]; explicit: boolean } {
  const named = extractExplicitLeaveDates(text, receivedAt);
  if (named.dates.length) return { dates: named.dates, explicit: true };
  // Only days worked are named ("I worked on December 21") -- no leave day.
  if (named.onlyWorked) return { dates: [], explicit: true };
  const received = istDay(receivedAt);
  if (/\bday after tomorrow\b/i.test(text)) return { dates: [addDays(received, 2)], explicit: false };
  if (/\btomorrow\b/i.test(text) && !/\btoday\b/i.test(text)) return { dates: [addDays(received, 1)], explicit: false };
  if (/\byesterday\b/i.test(text) && !/\btoday\b/i.test(text)) return { dates: [addDays(received, -1)], explicit: false };
  return { dates: [received], explicit: false };
}
