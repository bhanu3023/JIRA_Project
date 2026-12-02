// Read-only: for a fixed list of tickets, check whether any of their SLA
// breaches actually happened in the 6:00 AM - 1:00 PM IST window.
// Uses sla_snapshot (the frozen, authoritative per-policy breach record
// computed once when each ticket was resolved -- see the long comment next
// to its own UPDATE in jira-pg-api.ts) rather than recomputing live, so this
// is a pure read with zero risk of side effects and reflects exactly what
// the app itself already decided for each ticket.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const KEYS = [
  'CF-35536', 'CF-35039', 'CF-35198', 'CF-34745', 'CF-34725', 'CF-34838',
  'CF-35070', 'CF-34978', 'CF-35074', 'CF-35779', 'CF-35369', 'CF-34806',
  'CF-35215', 'CF-35458', 'CF-35403', 'CF-35038', 'CF-35316', 'CF-35071',
];

const IST_OFFSET_MIN = 5 * 60 + 30;
function toIst(iso) {
  const d = new Date(iso);
  const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60 * 1000);
  const hh = ist.getUTCHours();
  const mm = ist.getUTCMinutes();
  const label = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} IST`;
  const inWindow = hh >= 6 && hh < 13; // 6:00am - 12:59pm (up to but not including 1:00pm)
  return { label, inWindow, dateLabel: ist.toISOString().slice(0, 10) };
}

async function main() {
  const { rows } = await pool.query(
    `SELECT key, cf_key, id, summary, "resolvedAt", "statusId", sla_snapshot
     FROM issues WHERE key = ANY($1::text[]) OR cf_key = ANY($1::text[])`,
    [KEYS],
  );
  const found = new Set(rows.map((r) => r.cf_key || r.key));
  for (const k of KEYS) if (!found.has(k)) console.log(`${k}: NOT FOUND`);

  let anyInWindow = false;
  for (const key of KEYS) {
    const r = rows.find((row) => (row.cf_key || row.key) === key);
    if (!r) continue;
    if (!r.sla_snapshot) {
      console.log(`${key}: "${r.summary}" -- no frozen SLA snapshot (still open, or never computed/resolved). Can't determine breach time from stored data alone.`);
      continue;
    }
    const instances = Array.isArray(r.sla_snapshot) ? r.sla_snapshot : [];
    const breached = instances.filter((i) => i.isBreached);
    if (!breached.length) {
      console.log(`${key}: "${r.summary}" -- SLA snapshot present, NOT breached on any policy.`);
      continue;
    }
    for (const inst of breached) {
      const { label, inWindow, dateLabel } = toIst(inst.dueTime);
      if (inWindow) anyInWindow = true;
      console.log(`${key}: "${r.summary}" -- BREACHED policy "${inst.policyName}" (dept ${inst.deptName}) at ${dateLabel} ${label}${inWindow ? '  <<< WITHIN 6:00am-1:00pm window' : ''}`);
    }
  }
  console.log(`\n${anyInWindow ? 'YES' : 'NO'} -- at least one breach landed in the 6:00am-1:00pm IST window: ${anyInWindow}`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
