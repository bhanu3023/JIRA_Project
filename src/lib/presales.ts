// Pre-Sales-Team workflow constants and the email category detector.
// SLA hours themselves live in the Pre-Sales-Team sla_definitions policy
// (see setup-presales-sla.mjs / src/lib/sla-goal.ts), not here.

export const PRESALES_DEPT = 'Pre-Sales-Team';

export const isPresalesDept = (dept: string | null | undefined) =>
  String(dept || '').trim().toLowerCase() === PRESALES_DEPT.toLowerCase();

export const PRESALES_WORK_TYPE_LABELS: Record<string, string> = {
  demo: 'Demo',
  technical_discussion: 'Technical Discussions',
  poc: 'POC',
  security_assessment_enterprise: 'Security Assessment (Enterprise)',
  security_assessment_smb: 'Security Assessment (SMB)',
  rfp_rfq: 'RFP / RFQ',
  feasibility_check: 'Feasibility Check (New Combination / Existing Code Changes)',
  internal_presales_request: 'Internal Presales Requests',
};

// The "meeting" work types. Future Event (waiting on a scheduled meeting) and
// Duplicate Event are only offered for these, and once one of these tickets
// is picked up (assigned or moved out of Open) its resolution clock stays
// paused -- see applyPresalesAssignHook in jira-pg-api.ts.
export const FUTURE_EVENT_TYPES = new Set(['demo', 'technical_discussion', 'poc']);
export const isFutureEventStatus = (name: string | null | undefined) =>
  String(name || '').trim().toLowerCase() === 'future event';
export const isDuplicateEventStatus = (name: string | null | undefined) =>
  String(name || '').trim().toLowerCase() === 'duplicate event';

// 2-hour acknowledgement target, from creation until someone moves the
// ticket out of Open.
export const PRESALES_ACK_MS = 2 * 60 * 60 * 1000;

// Keyword rules, checked against the subject first (stronger signal), then
// the body. First rule to match wins, so the more specific ones come first.
// Security only gets a category when the email says which size of customer
// it is -- otherwise it's left for Presales to pick, rather than guessing a
// 24h vs 48h clock.
type Rule = { type: string; test: (t: string) => boolean };
const has = (re: RegExp) => (t: string) => re.test(t);
const SECURITY = /\b(security (assessment|questionnaire|review|audit|compliance)|infosec|vendor (risk )?assessment|soc ?2|iso ?27001|vapt|penetration test|pen test|data protection questionnaire|caiq|sig lite)\b/i;
const RULES: Rule[] = [
  { type: 'rfp_rfq', test: has(/\b(rfp|rfq|rfi|tender|request for (proposal|quotation|quote|information))\b/i) },
  { type: 'security_assessment_smb', test: (t) => SECURITY.test(t) && /\b(smb|small business|small and medium|mid[- ]?market)\b/i.test(t) },
  { type: 'security_assessment_enterprise', test: (t) => SECURITY.test(t) && /\benterprise\b/i.test(t) },
  { type: 'feasibility_check', test: has(/\b(feasib(le|ility)|is it possible|possible to (migrate|support)|new combination|unsupported combination|code changes?|custom(ization| development))\b/i) },
  { type: 'poc', test: has(/\b(poc|proof of concept|pilot migration|trial migration|test migration)\b/i) },
  { type: 'demo', test: has(/\b(demo|demonstration|product walkthrough|walk-?through|product tour)\b/i) },
  { type: 'technical_discussion', test: has(/\b(technical (discussion|call|meeting|session|clarification|query|questions?)|tech (call|discussion)|architecture (call|discussion|review)|solutioning)\b/i) },
  { type: 'internal_presales_request', test: has(/\b(internal (request|presales)|presales request|pricing (sheet|request)|sow|statement of work|sales deck|collateral|case study)\b/i) },
];

export function detectPresalesWorkType(subject: string | null | undefined, body: string | null | undefined): string | null {
  const s = String(subject || '');
  const b = String(body || '').slice(0, 20_000);
  // Subject alone, then body alone, then both together (e.g. "Security
  // questionnaire" in the subject with the customer's size only in the body).
  for (const text of [s, b, `${s}\n${b}`]) {
    if (!text.trim()) continue;
    for (const rule of RULES) if (rule.test(text)) return rule.type;
  }
  return null;
}
