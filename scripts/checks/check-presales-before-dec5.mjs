// Read-only: before touching anything, show exactly how many Pre-Sales-Team
// tickets were created before Dec 5, 2026, broken down by their CURRENT
// status -- this request is much larger in scale (hundreds of tickets, not
// the 25 from before), so this needs a real look at the numbers first.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const { rows: spaceRows } = await pool.query(`SELECT id, key, name FROM spaces WHERE key = 'TESTIN'`);
  const space = spaceRows[0];
  if (!space) { console.log('Space TESTIN not found.'); await pool.end(); return; }
  console.log(`Space: ${space.name} (${space.key})\n`);

  const { rows } = await pool.query(
    `SELECT s.name AS status_name, s.category AS status_category, count(*)::int AS n,
            count(*) FILTER (WHERE i."assigneeId" IS NULL)::int AS unassigned_n
     FROM issues i LEFT JOIN statuses s ON s.id = i."statusId"
     WHERE i."spaceId" = $1 AND lower(i.current_department) = 'pre-sales-team' AND i."createdAt" < '2026-12-05T00:00:00+05:30'
     GROUP BY s.name, s.category
     ORDER BY n DESC`,
    [space.id],
  );

  let total = 0, alreadyDone = 0, needsChange = 0;
  for (const r of rows) {
    total += r.n;
    if (r.status_category === 'done') alreadyDone += r.n;
    else needsChange += r.n;
    console.log(`  "${r.status_name}" (${r.status_category}): ${r.n} ticket(s), ${r.unassigned_n} unassigned`);
  }
  console.log(`\nTotal created before Dec 5, 2026 in Pre-Sales-Team: ${total}`);
  console.log(`Already in a done-category status (Resolved/Closed/etc.): ${alreadyDone}`);
  console.log(`Would actually need a status change to Resolved: ${needsChange}`);

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
