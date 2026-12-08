// Read-only, across every space: a resolved ticket's SLA gets frozen into
// sla_snapshot the first time it's computed after resolution, and is never
// recomputed after that (by design, so a later policy edit can't retroactively
// change a resolved ticket's verdict). Tickets with no real per-department SLA
// tracking (current_department never set -- plain boards like SAT_Board, not
// the Migration/Dev/Infra/QA dept-queue system) hit a bug where every
// non-sanity, space-wide SLA instance always froze with actualElapsedMs=0 and
// isBreached=false, regardless of how long the ticket actually took -- fixed
// in computeSLAInstancesPure (jira-pg-api.ts), but any ticket that already
// had a snapshot frozen under the old buggy logic keeps serving that wrong
// snapshot forever unless it's cleared so the fix can recompute it fresh.
// This finds every such ticket. Dry-run only -- see
// clear-stale-sla-snapshots.mjs for the write side.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const { rows } = await pool.query(
    `SELECT i.key, i."createdAt", i."resolvedAt", i.sla_snapshot, s.name AS space_name
     FROM issues i JOIN spaces s ON s.id = i."spaceId"
     WHERE i.sla_snapshot IS NOT NULL AND jsonb_array_length(i.sla_snapshot) > 0 AND i."resolvedAt" IS NOT NULL`,
  );

  let affectedTickets = 0;
  const bySpace = new Map();
  for (const r of rows) {
    const realElapsedMs = new Date(r.resolvedAt).getTime() - new Date(r.createdAt).getTime();
    const hasStaleInstance = (r.sla_snapshot || []).some(
      (inst) => !inst.sanity && !inst.deptName && inst.actualElapsedMs === 0 && realElapsedMs > 60_000,
    );
    if (!hasStaleInstance) continue;
    affectedTickets++;
    bySpace.set(r.space_name, (bySpace.get(r.space_name) || 0) + 1);
    console.log(`${r.key} (${r.space_name}): real elapsed=${Math.round(realElapsedMs / 60000)}m, snapshot said 0m/never-breached`);
  }

  console.log(`\nTotal affected: ${affectedTickets} ticket(s) across ${rows.length} resolved-with-snapshot tickets checked.`);
  for (const [space, n] of bySpace) console.log(` - ${space}: ${n}`);

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
