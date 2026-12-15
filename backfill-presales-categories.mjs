// One-time: give the OPEN Pre-Sales-Team tickets that have no category yet
// (e.g. type "emailed request" / "task") a category, using the same keyword
// rules new emails now get (src/lib/presales.ts -- copied below because this
// runs as plain node inside the container, without the app's TS build).
//
// Their Pre-Sales SLA clock is started fresh from the moment this is applied
// (not from when the ticket was created weeks ago), so switching on the new
// hours doesn't instantly mark every old ticket as breached.
//
// Tickets no rule matches are listed and left alone -- set their category on
// the ticket and the clock starts from there.
//
// Dry run by default (lists every ticket and what it would get); --apply writes.
// Usage: node backfill-presales-categories.mjs [--apply]
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');

const CATEGORIES = new Set([
  'demo', 'technical_discussion', 'poc', 'security_assessment_enterprise',
  'security_assessment_smb', 'rfp_rfq', 'feasibility_check', 'internal_presales_request',
]);

// Keep in sync with detectPresalesWorkType in src/lib/presales.ts.
const has = (re) => (t) => re.test(t);
const SECURITY = /\b(security (assessment|questionnaire|review|audit|compliance)|infosec|vendor (risk )?assessment|soc ?2|iso ?27001|vapt|penetration test|pen test|data protection questionnaire|caiq|sig lite)\b/i;
const RULES = [
  { type: 'rfp_rfq', test: has(/\b(rfp|rfq|rfi|tender|request for (proposal|quotation|quote|information))\b/i) },
  { type: 'security_assessment_smb', test: (t) => SECURITY.test(t) && /\b(smb|small business|small and medium|mid[- ]?market)\b/i.test(t) },
  { type: 'security_assessment_enterprise', test: (t) => SECURITY.test(t) && /\benterprise\b/i.test(t) },
  { type: 'feasibility_check', test: has(/\b(feasib(le|ility)|is it possible|possible to (migrate|support)|new combination|unsupported combination|code changes?|custom(ization| development))\b/i) },
  { type: 'poc', test: has(/\b(poc|proof of concept|pilot migration|trial migration|test migration)\b/i) },
  { type: 'demo', test: has(/\b(demo|demonstration|product walkthrough|walk-?through|product tour)\b/i) },
  { type: 'technical_discussion', test: has(/\b(technical (discussion|call|meeting|session|clarification|query|questions?)|tech (call|discussion)|architecture (call|discussion|review)|solutioning)\b/i) },
  { type: 'internal_presales_request', test: has(/\b(internal (request|presales)|presales request|pricing (sheet|request)|sow|statement of work|sales deck|collateral|case study)\b/i) },
];
const stripHtml = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
function detect(subject, body) {
  const s = String(subject || '');
  const b = stripHtml(body).slice(0, 20000);
  for (const text of [s, b, `${s}\n${b}`]) {
    if (!text.trim()) continue;
    for (const r of RULES) if (r.test(text)) return r.type;
  }
  return null;
}

async function main() {
  const { rows } = await pool.query(
    `SELECT i.id, COALESCE(i.cf_key, i.key) AS key, i.type, i.summary, i.description, i.current_department, i.dept_sla_log
       FROM issues i
      WHERE LOWER(TRIM(COALESCE(i.current_department, ''))) = 'pre-sales-team'
        AND i."resolvedAt" IS NULL
      ORDER BY i."createdAt" ASC`,
  );
  const todo = rows.filter((r) => !CATEGORIES.has(String(r.type || '').toLowerCase()));
  console.log(`Open Pre-Sales-Team tickets: ${rows.length}; without a category: ${todo.length}\n`);

  let matched = 0;
  const counts = {};
  for (const r of todo) {
    const type = detect(r.summary, r.description);
    const title = String(r.summary || '').replace(/\s+/g, ' ').slice(0, 70);
    if (type) {
      matched++;
      counts[type] = (counts[type] || 0) + 1;
      console.log(`  ${r.key}  -> ${type.padEnd(31)} ${title}`);
    } else {
      console.log(`  ${r.key}  [no match -- set manually]  ${title}`);
    }
    if (APPLY) {
      // Clock starts fresh from now for every one of these, matched or not,
      // so a category set by hand later doesn't count back to creation.
      const log = r.dept_sla_log || {};
      log[r.current_department] = { started_at: new Date().toISOString(), elapsed_ms: 0, status: 'running', paused_at: null };
      await pool.query(
        `UPDATE issues SET type = COALESCE($1, type), dept_sla_log = $2::jsonb, dept_sla_started_at = NOW(), "updatedAt" = NOW() WHERE id = $3`,
        [type, JSON.stringify(log), r.id],
      );
    }
  }
  console.log(`\nWould categorise ${matched} of ${todo.length}:`);
  for (const [t, n] of Object.entries(counts)) console.log(`  ${t}: ${n}`);
  console.log(`Left for manual category: ${todo.length - matched}`);
  console.log(APPLY ? '\nApplied (clocks started from now).' : '\nDry run only. Re-run with --apply to write. Clocks start from the moment you apply.');
}

main().then(() => pool.end()).catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
