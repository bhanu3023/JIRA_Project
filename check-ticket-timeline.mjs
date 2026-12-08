// Read-only: full timeline for one ticket -- status/field history, worklogs,
// and comments, all ordered by time -- to verify a specific claim about when
// someone actually resolved it (e.g. "I closed it within 2 minutes").
// Usage: TICKET_KEY=CF-35990 node check-ticket-timeline.mjs
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const TICKET_KEY = process.env.TICKET_KEY;
if (!TICKET_KEY) {
  console.log('Set TICKET_KEY=<key> before running this script.');
  process.exit(1);
}

async function main() {
  const { rows: issueRows } = await pool.query(
    `SELECT id, key, cf_key, summary, "createdAt", "updatedAt", "resolvedAt", sla_snapshot
     FROM issues WHERE key = $1 OR cf_key = $1 LIMIT 1`,
    [TICKET_KEY],
  );
  if (!issueRows.length) { console.log(`Ticket ${TICKET_KEY} not found.`); await pool.end(); return; }
  const issue = issueRows[0];
  console.log(`${issue.cf_key || issue.key} -- "${issue.summary}"`);
  console.log(`Created: ${issue.createdAt.toISOString()}`);
  console.log(`Updated: ${issue.updatedAt.toISOString()}`);
  console.log(`Resolved: ${issue.resolvedAt ? issue.resolvedAt.toISOString() : '(not resolved)'}\n`);

  const { rows: history } = await pool.query(
    `SELECT field, "oldValue", "newValue", "authorName", "authorEmail", "createdAt" FROM issue_history WHERE "issueId" = $1 ORDER BY "createdAt" ASC`,
    [issue.id],
  );
  const { rows: worklogs } = await pool.query(
    `SELECT department, "timeSpentMinutes", description, "workDate", "authorName", "createdAt" FROM issue_worklogs WHERE "issueId" = $1 ORDER BY "createdAt" ASC`,
    [issue.id],
  );
  const { rows: comments } = await pool.query(
    `SELECT body, "authorName", "createdAt" FROM comments WHERE "issueId" = $1 ORDER BY "createdAt" ASC`,
    [issue.id],
  );

  const timeline = [
    ...history.map(h => ({ at: h.createdAt, label: `HISTORY  [${h.field}] ${h.oldValue ?? ''} -> ${h.newValue ?? ''}  by ${h.authorName || h.authorEmail || '?'}` })),
    ...worklogs.map(w => ({ at: w.createdAt, label: `WORKLOG  ${w.timeSpentMinutes}m "${w.description || ''}" (dept: ${w.department})  by ${w.authorName}` })),
    ...comments.map(c => ({ at: c.createdAt, label: `COMMENT  "${(c.body || '').slice(0, 80)}"  by ${c.authorName}` })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  console.log('--- Full timeline ---');
  for (const t of timeline) console.log(`${new Date(t.at).toISOString()}  ${t.label}`);

  console.log('\n--- SLA snapshot (frozen at resolution) ---');
  console.log(JSON.stringify(issue.sla_snapshot, null, 2));

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
