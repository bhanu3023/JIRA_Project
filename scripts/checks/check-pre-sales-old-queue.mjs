// Read-only: check whether "Pre-Sales-Old" (or any department name with a
// '-old' style suffix, likely a leftover from the Pre-Sales queue merge)
// has any real, active members anywhere -- if it has zero, EVERY ticket
// currently stuck in that department can only ever be resolved by an admin,
// regardless of the reporter/assignee exception being added.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const { rows: cqRows } = await pool.query(`SELECT space_key, queues FROM custom_queues`);
  let anyFound = false;
  for (const row of cqRows) {
    const queues = row.queues || [];
    for (const q of queues) {
      if (String(q.name || '').toLowerCase().includes('pre-sales')) {
        anyFound = true;
        const memberIds = q.memberIds || [];
        const activeMembers = memberIds.length
          ? (await pool.query(
              `SELECT id, "firstName", "lastName", "isActive" FROM users WHERE id = ANY($1::text[])`,
              [memberIds],
            )).rows
          : [];
        const activeCount = activeMembers.filter((m) => m.isActive !== false).length;
        console.log(`Space ${row.space_key} — queue "${q.name}": ${memberIds.length} configured member(s), ${activeCount} active.`);
        if (activeCount === 0) {
          console.log(`  >>> ZERO active members -- any ticket with current_department="${q.name}" can ONLY be resolved by an admin right now.`);
        }
      }
    }
  }
  if (!anyFound) console.log('No queue with "pre-sales" in its name found in custom_queues at all.');

  // Also: how many tickets across the whole system are actually sitting in
  // a department literally named "Pre-Sales-Old" right now (not just this
  // one ticket) -- tells us if this is a one-off or a wider problem.
  const { rows: stuckCount } = await pool.query(
    `SELECT count(*)::int AS n FROM issues WHERE current_department ILIKE 'pre-sales-old'`,
  );
  console.log(`\nTickets currently sitting with current_department = "Pre-Sales-Old" (any case): ${stuckCount[0].n}`);

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
