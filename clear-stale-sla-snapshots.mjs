// Clears sla_snapshot (sets it back to NULL) for every ticket flagged by
// check-stale-sla-snapshots.mjs, so the next time its SLA is computed it
// runs through the now-fixed computeSLAInstancesPure logic and re-freezes
// with the real elapsed time / correct breach verdict instead of serving
// the stale "0ms, never breached" snapshot forever. Dry-run by default;
// --apply to write.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');

async function main() {
  const { rows } = await pool.query(
    `SELECT i.id, i.key, i."createdAt", i."resolvedAt", i.sla_snapshot, s.name AS space_name
     FROM issues i JOIN spaces s ON s.id = i."spaceId"
     WHERE i.sla_snapshot IS NOT NULL AND jsonb_array_length(i.sla_snapshot) > 0 AND i."resolvedAt" IS NOT NULL`,
  );

  const toClear = [];
  for (const r of rows) {
    const realElapsedMs = new Date(r.resolvedAt).getTime() - new Date(r.createdAt).getTime();
    const hasStaleInstance = (r.sla_snapshot || []).some(
      (inst) => !inst.sanity && !inst.deptName && inst.actualElapsedMs === 0 && realElapsedMs > 60_000,
    );
    if (hasStaleInstance) toClear.push(r);
  }

  console.log(`${toClear.length} ticket(s) to clear:`);
  for (const r of toClear) {
    console.log(` - ${r.key} (${r.space_name})`);
    if (APPLY) {
      await pool.query(`UPDATE issues SET sla_snapshot = NULL WHERE id = $1`, [r.id]);
    }
  }

  console.log(APPLY ? '\nApplied.' : '\nDry run only -- re-run with --apply to write.');
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
