// Read-only: for every resolved SAT_Board ticket, find when it first
// entered "In Progress" (from issue_history's status-field rows) and
// compare to resolvedAt, so we know the real in-progress-to-resolved
// duration per ticket before deciding how to log it. Also flags whether a
// worklog entry already exists for that ticket.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

function fmtDuration(ms) {
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}h ${rem}m`;
}

async function main() {
  const { rows: spaceRows } = await pool.query(`SELECT id FROM spaces WHERE key = 'SB'`);
  const space = spaceRows[0];
  if (!space) { console.log('SAT_Board (key=SB) not found.'); await pool.end(); return; }

  const { rows: issues } = await pool.query(
    `SELECT id, key, summary, "createdAt", "resolvedAt" FROM issues
     WHERE "spaceId" = $1 AND "resolvedAt" IS NOT NULL ORDER BY "createdAt" ASC`,
    [space.id],
  );
  console.log(`Resolved SAT_Board tickets: ${issues.length}\n`);

  for (const issue of issues) {
    const { rows: history } = await pool.query(
      `SELECT "oldValue", "newValue", "createdAt" FROM issue_history
       WHERE "issueId" = $1 AND field = 'status' ORDER BY "createdAt" ASC`,
      [issue.id],
    );
    const firstInProgress = history.find((h) => /in progress/i.test(h.newValue || ''));
    const { rows: wl } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM issue_worklogs WHERE "issueId" = $1`,
      [issue.id],
    );
    const startedAt = firstInProgress ? new Date(firstInProgress.createdAt) : new Date(issue.createdAt);
    const resolvedAt = new Date(issue.resolvedAt);
    const durMs = resolvedAt.getTime() - startedAt.getTime();
    console.log(
      `${issue.key} | started=${startedAt.toISOString()} (${firstInProgress ? 'from history' : 'no In Progress row -- used createdAt'}) `
      + `| resolved=${resolvedAt.toISOString()} | duration=${fmtDuration(Math.max(0, durMs))} | existing worklogs=${wl[0].n}`,
    );
  }

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
