// SAT_Board's only SLA policy ("Time to Resolution") is sitting inactive,
// which is why no ticket in the space shows an SLA -- every SLA
// computation in the app filters sla_definitions WHERE status = 'active'.
// Flips that one row to active. Dry-run by default; --apply to write.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');

async function main() {
  const { rows: spaceRows } = await pool.query(`SELECT id, key, name FROM spaces WHERE key = 'SB'`);
  const space = spaceRows[0];
  if (!space) { console.log('SAT_Board (key=SB) not found.'); await pool.end(); return; }

  const { rows: policies } = await pool.query(
    `SELECT id, name, status FROM sla_definitions WHERE "spaceId" = $1`,
    [space.id],
  );
  const inactive = policies.filter((p) => p.status !== 'active');
  if (!inactive.length) {
    console.log('No inactive SLA policies found for SAT_Board -- nothing to do.');
    await pool.end();
    return;
  }
  for (const p of inactive) {
    console.log(`${APPLY ? 'Activating' : '[dry-run] would activate'}: "${p.name}" (${p.id}), currently status=${p.status}`);
    if (APPLY) {
      await pool.query(`UPDATE sla_definitions SET status = 'active', "updatedAt" = NOW() WHERE id = $1`, [p.id]);
    }
  }
  console.log(APPLY ? '\nApplied.' : '\nDry run only -- re-run with --apply to write.');
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
