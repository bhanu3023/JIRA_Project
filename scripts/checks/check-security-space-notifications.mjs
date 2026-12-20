// Read-only: for the "Security" space, check whether recent ticket-created
// and ticket-assigned email notifications actually succeeded, using the
// real notification_log table (not just reading the code path).
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const { rows: spaceRows } = await pool.query(
    `SELECT id, key, name FROM spaces WHERE name ILIKE '%security%' OR key ILIKE '%security%' OR key ILIKE '%SE%' LIMIT 5`,
  );
  console.log('Matching spaces:', spaceRows.map((s) => `${s.name} (${s.key})`).join(', ') || 'NONE FOUND');
  const space = spaceRows.find((s) => s.name.toLowerCase() === 'security') || spaceRows[0];
  if (!space) { await pool.end(); return; }
  console.log(`\nUsing space: ${space.name} (${space.key})\n`);

  const { rows: recentIssues } = await pool.query(
    `SELECT i.key, i.cf_key, i.summary, i."createdAt", i."assigneeId", a.email AS assignee_email, a."firstName" AS assignee_first
     FROM issues i LEFT JOIN users a ON a.id = i."assigneeId"
     WHERE i."spaceId" = $1 ORDER BY i."createdAt" DESC LIMIT 10`,
    [space.id],
  );

  for (const issue of recentIssues) {
    const displayKey = issue.cf_key || issue.key;
    console.log(`=== ${displayKey}: "${issue.summary}" (created ${issue.createdAt}) ===`);
    console.log(`    assignee: ${issue.assignee_first || 'NONE'} <${issue.assignee_email || 'none'}>`);

    const { rows: logRows } = await pool.query(
      `SELECT success, subject, recipients, method, error, "createdAt"
       FROM notification_log
       WHERE subject ILIKE $1
       ORDER BY "createdAt" ASC`,
      [`%${displayKey}%`],
    );
    if (!logRows.length) {
      console.log('    NO notification_log rows found for this ticket at all.');
    } else {
      for (const l of logRows) {
        console.log(`    [${l.createdAt.toISOString()}] ${l.success ? 'OK  ' : 'FAIL'} method=${l.method} subject="${l.subject}" to=${l.recipients}${l.error ? ` error=${l.error}` : ''}`);
      }
    }
    console.log('');
  }

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
