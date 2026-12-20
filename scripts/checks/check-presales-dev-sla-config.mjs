// Read-only: what SLA policies and queue statuses exist today for the
// Pre-Sales-Team and Dev queues, and how Pre-Sales-Team tickets are spread
// across work types -- needed before adding a work-type-based SLA for
// Pre-Sales-Team and a priority-based Dev SLA for the tickets it routes to Dev.
// Usage: node check-presales-dev-sla-config.mjs
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const { rows: queueRows } = await pool.query(`SELECT space_key, queues FROM custom_queues`);
  const spaceKeys = new Set();
  for (const r of queueRows) {
    for (const q of r.queues || []) {
      const name = String(q.name || '').toLowerCase();
      if (name === 'pre-sales-team' || name === 'dev') {
        spaceKeys.add(r.space_key);
        console.log(`\n=== Queue "${q.name}" on space ${r.space_key} (id ${q.id}) ===`);
        for (const s of q.queueStatuses || []) {
          console.log(`  status: ${JSON.stringify({ id: s.id, name: s.name, category: s.category })}`);
        }
        const keys = Object.keys(q).filter((k) => k !== 'queueStatuses');
        console.log(`  other queue fields: ${keys.join(', ')}`);
      }
    }
  }

  for (const key of spaceKeys) {
    const { rows: [space] } = await pool.query(`SELECT id, key, name FROM spaces WHERE key = $1`, [key]);
    if (!space) continue;
    console.log(`\n=== SLA policies on ${space.key} (${space.name}) ===`);
    const { rows: pols } = await pool.query(
      `SELECT id, name, dept_name, status, goals FROM sla_definitions WHERE "spaceId" = $1 ORDER BY dept_name NULLS FIRST, name`,
      [space.id],
    );
    for (const p of pols) {
      console.log(`\n- ${p.name} | dept=${p.dept_name ?? '(all)'} | status=${p.status} | id=${p.id}`);
      console.log(`  goals: ${JSON.stringify(p.goals)}`);
    }

    const { rows: types } = await pool.query(
      `SELECT type, COUNT(*)::int AS n,
              COUNT(*) FILTER (WHERE "resolvedAt" IS NULL)::int AS open_n
         FROM issues
        WHERE "spaceId" = $1 AND LOWER(TRIM(COALESCE(current_department,''))) = 'pre-sales-team'
        GROUP BY type ORDER BY n DESC`,
      [space.id],
    );
    console.log(`\n=== Pre-Sales-Team tickets on ${space.key} by work type (total / still open) ===`);
    for (const t of types) console.log(`  ${t.type}: ${t.n} / ${t.open_n}`);
  }

  await pool.end();
}

main().catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
