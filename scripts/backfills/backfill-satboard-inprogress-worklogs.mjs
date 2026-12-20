// For every resolved SAT_Board ticket that has NO worklog yet (the 9
// bugfix-log tickets already have one each and are skipped), log one
// worklog entry recording the real time spent from when it first entered
// "In Progress" (per issue_history) to when it was resolved -- confirmed
// per-ticket via check-satboard-inprogress-to-resolved.mjs first. Author is
// the ticket's assignee, falling back to its reporter, falling back to
// ADMIN_EMAIL if neither is set. Dry-run by default; --apply to write.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
if (!ADMIN_EMAIL) {
  console.log('Set ADMIN_EMAIL=<your email> before running this script (used as the fallback author).');
  process.exit(1);
}

function rid() {
  return 'id_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}
function fmtDuration(ms) {
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

async function main() {
  const { rows: spaceRows } = await pool.query(`SELECT id, key FROM spaces WHERE key = 'SB'`);
  const space = spaceRows[0];
  if (!space) { console.log('SAT_Board (key=SB) not found.'); await pool.end(); return; }

  const { rows: adminRows } = await pool.query(
    `SELECT id, "firstName", "lastName", email FROM users WHERE lower(email) = lower($1) LIMIT 1`,
    [ADMIN_EMAIL],
  );
  if (!adminRows.length) { console.log(`Admin user not found for ${ADMIN_EMAIL} -- aborting.`); await pool.end(); process.exit(1); }
  const admin = adminRows[0];

  const { rows: issues } = await pool.query(
    `SELECT id, key, "assigneeId", "reporterId", "createdAt", "resolvedAt" FROM issues
     WHERE "spaceId" = $1 AND "resolvedAt" IS NOT NULL ORDER BY "createdAt" ASC`,
    [space.id],
  );

  let created = 0, skipped = 0;
  for (const issue of issues) {
    const { rows: wl } = await pool.query(`SELECT COUNT(*)::int AS n FROM issue_worklogs WHERE "issueId" = $1`, [issue.id]);
    if (wl[0].n > 0) { skipped++; continue; }

    const { rows: history } = await pool.query(
      `SELECT "newValue", "createdAt" FROM issue_history WHERE "issueId" = $1 AND field = 'status' ORDER BY "createdAt" ASC`,
      [issue.id],
    );
    const firstInProgress = history.find((h) => /in progress/i.test(h.newValue || ''));
    const startedAt = firstInProgress ? new Date(firstInProgress.createdAt) : new Date(issue.createdAt);
    const resolvedAt = new Date(issue.resolvedAt);
    const minutes = Math.max(1, Math.round((resolvedAt.getTime() - startedAt.getTime()) / 60000));

    let authorId = issue.assigneeId || issue.reporterId || admin.id;
    const { rows: authorRows } = await pool.query(
      `SELECT "firstName", "lastName", email FROM users WHERE id = $1`,
      [authorId],
    );
    const a = authorRows[0] || admin;
    const authorName = `${a.firstName || ''} ${a.lastName || ''}`.trim() || a.email;

    console.log(
      `${APPLY ? 'Logging' : '[dry-run] would log'} ${issue.key}: ${fmtDuration(resolvedAt.getTime() - startedAt.getTime())}`
      + ` (${minutes}m) by ${authorName} <${a.email}>, workDate=${startedAt.toISOString().slice(0, 10)}`,
    );

    if (APPLY) {
      await pool.query(
        `INSERT INTO issue_worklogs (id, "issueId", department, "timeSpentMinutes", description, "workDate", "authorId", "authorName", "authorEmail", "createdAt")
         VALUES ($1, $2, $3, $4, 'In Progress to Resolved (backfilled)', $5::timestamptz, $6, $7, $8, $5::timestamptz)`,
        [rid(), issue.id, space.key, minutes, startedAt.toISOString(), authorId, authorName, a.email],
      );
    }
    created++;
  }

  console.log(`\n${APPLY ? 'Applied' : 'Dry run'}: ${created} worklog(s) ${APPLY ? 'created' : 'would be created'}, ${skipped} ticket(s) already had a worklog and were skipped.`);
  if (!APPLY) console.log('Re-run with --apply to write.');
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
