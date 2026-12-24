/**
 * llm-service.ts
 *
 * Thin wrapper around an LLM API, used by the automatic Root Cause / Fix
 * Description drafting agent (runAiSuggestionScan in jira-pg-api.ts,
 * scheduled in instrumentation.ts). Deliberately narrow -- one function,
 * one purpose -- rather than a general-purpose LLM client, since that's
 * the only thing this app currently needs an LLM for.
 *
 * Supports any of these, tried in this order:
 *   1. OPENAI_API_KEY      -- OpenAI's Chat Completions API (gpt-4o-mini by
 *      default -- cost-effective, appropriate for a short drafting task on
 *      a limited credit budget; override with OPENAI_MODEL).
 *   2. ANTHROPIC_API_KEY    -- Anthropic's Messages API, if that's what's
 *      configured instead (override the model with ANTHROPIC_MODEL).
 *   3. Local Ollama (no key needed) -- runs inside this app's own Docker
 *      Compose stack (see the `ollama` service in docker-compose.yml),
 *      reachable at OLLAMA_URL (defaults to http://ollama:11434, the
 *      compose service's own DNS name). Always tried last, and only if
 *      actually reachable, so it's a free no-account fallback rather than
 *      something that has to be explicitly turned on.
 * If none of the three work, every call here returns null (never throws)
 * and logs why -- the feature just stays off, the same graceful-degradation
 * shape as the email sender when no SMTP/OAuth account is configured.
 */

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://ollama:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llama3.2:3b';

export interface TicketDraftContext {
  key: string;
  summary: string;
  description: string | null;
  department: string | null;
  priority: string | null;
  // Plain-text comment bodies, oldest first, already HTML-stripped by the
  // caller -- this module doesn't know about this app's own rich-text
  // format and shouldn't need to.
  comments: string[];
}

export interface TicketDraft {
  rootCause: string;
  fixDescription: string;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function buildPrompt(ctx: TicketDraftContext): string {
  const commentsBlock = ctx.comments.length
    ? ctx.comments.map((c, i) => `[Comment ${i + 1}] ${truncate(c, 1500)}`).join('\n\n')
    : '(no comments)';

  return `You are drafting a Root Cause and Fix Description for a resolved support ticket, to be reviewed and approved by the agent who worked it before it's saved -- not published automatically. Base your answer ONLY on the information below; never invent technical details, error codes, or steps that aren't actually present in it.

Ticket: ${ctx.key}
Department: ${ctx.department || 'unknown'}
Priority: ${ctx.priority || 'unknown'}
Summary: ${ctx.summary}
Description: ${truncate(ctx.description || '(none)', 2000)}

Comments (chronological):
${commentsBlock}

If the comments and description genuinely don't contain enough information to determine a real root cause and fix (e.g. the ticket was resolved with no technical detail at all), respond with exactly: INSUFFICIENT_INFO

Otherwise respond with ONLY a JSON object, no other text, in this exact shape:
{"rootCause": "one or two sentences describing what actually caused the issue", "fixDescription": "one or two sentences describing what was actually done to resolve it"}`;
}

function parseDraftResponse(text: string): TicketDraft | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed === 'INSUFFICIENT_INFO') return null;
  const jsonText = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed?.rootCause || !parsed?.fixDescription) return null;
    return { rootCause: String(parsed.rootCause).trim(), fixDescription: String(parsed.fixDescription).trim() };
  } catch {
    return null;
  }
}

async function draftViaOpenAI(ctx: TicketDraftContext): Promise<TicketDraft | null> {
  const res = await fetch(OPENAI_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      max_tokens: 500,
      messages: [{ role: 'user', content: buildPrompt(ctx) }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    console.error(`[LLM] OpenAI API ${res.status} for ${ctx.key}:`, await res.text().catch(() => ''));
    return null;
  }
  const data: any = await res.json();
  const text: string = data?.choices?.[0]?.message?.content || '';
  return parseDraftResponse(text);
}

async function draftViaAnthropic(ctx: TicketDraftContext): Promise<TicketDraft | null> {
  const res = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 500,
      messages: [{ role: 'user', content: buildPrompt(ctx) }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    console.error(`[LLM] Anthropic API ${res.status} for ${ctx.key}:`, await res.text().catch(() => ''));
    return null;
  }
  const data: any = await res.json();
  const text: string = data?.content?.[0]?.text || '';
  return parseDraftResponse(text);
}

async function draftViaOllama(ctx: TicketDraftContext): Promise<TicketDraft | null> {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      stream: false,
      messages: [{ role: 'user', content: buildPrompt(ctx) }],
    }),
    // Local inference on CPU is slower than a hosted API -- this job runs
    // in the background every 30 minutes, so there's no user waiting on
    // it, hence the generous timeout.
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    console.error(`[LLM] Ollama ${res.status} for ${ctx.key}:`, await res.text().catch(() => ''));
    return null;
  }
  const data: any = await res.json();
  const text: string = data?.message?.content || '';
  return parseDraftResponse(text);
}

/**
 * Drafts a Root Cause and Fix Description from a resolved ticket's own
 * content -- never invents anything beyond what's in the summary,
 * description, and comments. Returns null if there's too little content to
 * draft anything meaningful from (e.g. zero comments and a one-line
 * description), if no provider is reachable, or if the call fails for any
 * reason -- a missing suggestion is always the safe failure mode here,
 * never a fabricated one.
 */
export async function draftRootCauseAndFixDescription(ctx: TicketDraftContext): Promise<TicketDraft | null> {
  try {
    if (OPENAI_API_KEY) return await draftViaOpenAI(ctx);
    if (ANTHROPIC_API_KEY) return await draftViaAnthropic(ctx);
    return await draftViaOllama(ctx);
  } catch (e: any) {
    console.error(`[LLM] Draft failed for ${ctx.key}:`, e?.message || e);
    return null;
  }
}

// ── Leave-mail classification (worklog digest) ──────────────────────────────
// Used by getLeavesForDigest in jira-pg-api.ts. Only the hosted providers
// (OpenAI / Anthropic) are used: working out dates like "tomorrow" or
// "24th-26th" needs a capable model, and the digest must not wait minutes
// on local CPU inference. With no key set this returns null and the caller
// uses its own rule (the mail's received date is the leave day).

export interface LeaveMailInput {
  id: string;
  from: string;
  receivedAtIst: string; // "YYYY-MM-DD HH:mm (Weekday)" in IST
  subject: string;
  preview: string;
}

export interface LeaveMailVerdict {
  id: string;
  isLeave: boolean;
  dates: string[]; // YYYY-MM-DD, IST
  halfDay: boolean;
}

function buildLeavePrompt(mails: LeaveMailInput[]): string {
  const list = mails.map((m) => JSON.stringify({
    id: m.id, from: m.from, received: m.receivedAtIst,
    subject: truncate(m.subject, 200), body: truncate(m.preview, 1500),
  })).join('\n');
  return `Each line below is an email an employee sent to their manager. Decide for each whether the sender is telling us THEY are on leave (absent from work: leave, sick, day off, personal work, out of office) and on which calendar dates (India time).

Rules:
- Resolve relative words ("today", "tomorrow", "Monday", "this Friday") against the email's received date.
- The leave days are the dates the email names, NOT the day it was sent: an email received on 2026-12-23 asking for leave on "December 30 and 31" means 2026-12-30 and 2026-12-31 only.
- If no date is mentioned, the leave day is the received date.
- Days the sender will be back / rejoin on are not leave days, and days the sender says they WORKED on ("I worked on December 21", "you asked me to work on my comp-off day, December 21, which I did") are not leave days.
- A compensatory off (comp-off) the sender is taking counts as leave.
- A date range means every day in the range.
- isLeave is false for: someone else's leave, "back from leave", leave policy/holiday-list mails, approvals of other people's leave, work-from-home, or anything that is not the sender being absent.
- halfDay is true only when the mail says half day / first half / second half / leaving early for part of the day.

Emails:
${list}

Respond with ONLY a JSON array, no other text, one object per email in this exact shape:
[{"id": "...", "isLeave": true, "dates": ["YYYY-MM-DD"], "halfDay": false}]`;
}

function parseLeaveResponse(text: string): LeaveMailVerdict[] | null {
  const jsonText = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((v: any) => v && typeof v.id === 'string')
      .map((v: any) => ({
        id: v.id,
        isLeave: v.isLeave === true,
        dates: Array.isArray(v.dates) ? v.dates.filter((d: any) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) : [],
        halfDay: v.halfDay === true,
      }));
  } catch {
    return null;
  }
}

/** Returns a verdict per mail, or null when no hosted key is set or the call fails. */
export async function classifyLeaveMails(mails: LeaveMailInput[]): Promise<LeaveMailVerdict[] | null> {
  if (!mails.length) return [];
  if (!OPENAI_API_KEY && !ANTHROPIC_API_KEY) return null;
  const prompt = buildLeavePrompt(mails);
  const maxTokens = Math.min(4000, 200 + mails.length * 60);
  try {
    let text = '';
    if (OPENAI_API_KEY) {
      const res = await fetch(OPENAI_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_API_KEY}` },
        body: JSON.stringify({ model: OPENAI_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) { console.error(`[LLM] OpenAI API ${res.status} (leave mails):`, await res.text().catch(() => '')); return null; }
      const data: any = await res.json();
      text = data?.choices?.[0]?.message?.content || '';
    } else {
      const res = await fetch(ANTHROPIC_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) { console.error(`[LLM] Anthropic API ${res.status} (leave mails):`, await res.text().catch(() => '')); return null; }
      const data: any = await res.json();
      text = data?.content?.[0]?.text || '';
    }
    const verdicts = parseLeaveResponse(text);
    if (!verdicts) console.error('[LLM] Leave-mail response was not valid JSON:', truncate(text, 300));
    return verdicts;
  } catch (e: any) {
    console.error('[LLM] Leave-mail classification failed:', e?.message || e);
    return null;
  }
}
