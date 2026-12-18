// One-off: move tickets from the old Ticket Category names to the new list
// (src/lib/ticket-categories.ts). Matching ignores case and surrounding
// spaces. Only the category changes: updatedAt and history are left alone,
// so the Filters "Updated" dates and activity feeds aren't disturbed.
//
// Left as they are, by decision (no match in the new list; recategorise by
// hand): "API Errors & Timeouts", "Groups & Duplication Testing",
// "Data Updates & Access Requests". Infra's "Daily Task" isn't touched either.
//
// Dry run by default: shows how many tickets each rename would move. Add
// --apply to write (all renames in one transaction).
//   docker cp migrate-ticket-categories.mjs jira_app:/app/ && docker exec jira_app node migrate-ticket-categories.mjs
import pg from 'pg';

const APPLY = process.argv.includes('--apply');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const RENAMES = [
  ['Data / Content Not Migrating', 'Data / Content Missing'],
  ['Server, Cloud & Job Management', 'Server & Job Management'],
  ['Delta, Comparison & Validation', 'Delta Migration, Comparison & Validation'],
  ['Links & Hyperlinks', 'Hyperlinks Migration'],
  ['User Missing or Not Sync', 'User Missing / Not Syncing'],
  ['UI & Reporting', 'UI & Reporting Issues'],
  ['Customization & Enhancements', 'Customization & Feature Enhancements'],
  // Sanity clocks accept both names, so this doesn't affect any SLA.
  ['Sanity', 'Sanity Testing'],
  ['Calander Issues', 'Calendar Issues'],
  // Same name in both lists: only tidies differences in case/spacing.
  ['Conflict & Retry Handling', 'Conflict & Retry Handling'],
  ['Stuck / In-Progress Status', 'Stuck / In-Progress Status'],
  ['Permissions & User Mapping', 'Permissions & User Mapping'],
  ['Reports & CSV Export', 'Reports & CSV Export'],
];

async function main() {
  console.log(APPLY ? 'APPLY mode: writing changes.\n' : 'DRY RUN: nothing is written. Add --apply to move them.\n');

  const before = await pool.query(
    `SELECT "ticketCategory" AS cat, COUNT(*)::int AS n FROM issues
     WHERE COALESCE(TRIM("ticketCategory"), '') <> '' GROUP BY 1 ORDER BY 2 DESC`,
  );
  console.log('Categories in use now:');
  for (const r of before.rows) console.log(`  ${String(r.n).padStart(6)}  ${r.cat}`);
  console.log('');

  const client = await pool.connect();
  let total = 0;
  try {
    if (APPLY) await client.query('BEGIN');
    for (const [from, to] of RENAMES) {
      // Rows that need changing: matching name but not already exactly `to`.
      const where = `LOWER(TRIM("ticketCategory")) = LOWER($1) AND "ticketCategory" IS DISTINCT FROM $2`;
      const res = APPLY
        ? await client.query(`UPDATE issues SET "ticketCategory" = $2 WHERE ${where}`, [from, to])
        : await client.query(`SELECT COUNT(*)::int AS n FROM issues WHERE ${where}`, [from, to]);
      const n = APPLY ? res.rowCount : res.rows[0].n;
      if (!n) continue;
      total += n;
      console.log(`  ${String(n).padStart(6)}  "${from}" -> "${to}"`);
    }
    if (APPLY) await client.query('COMMIT');
  } catch (e) {
    if (APPLY) await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  console.log(`\n${total} ticket(s) ${APPLY ? 'moved' : 'would be moved'}.`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
