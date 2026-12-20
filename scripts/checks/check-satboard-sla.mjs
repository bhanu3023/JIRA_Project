// Read-only: why does SAT_Board show no SLA? Dump every sla_definitions
// row for the space (active or not, dept-scoped or space-wide), plus a
// sample of its issues' department/category/sla-related columns, so we can
// tell whether there's simply no policy configured vs. something broken.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const { rows: spaceRows } = await pool.query(`SELECT id, key, name FROM spaces WHERE key = 'SB'`);
  const space = spaceRows[0];
  if (!space) { console.log('SAT_Board (key=SB) not found.'); await pool.end(); return; }
  console.log('Space:', space, '\n');

  const { rows: policies } = await pool.query(
    `SELECT id, name, status, dept_name, "startCondition", "pauseStatuses", "stopCondition", goals, "createdAt"
     FROM sla_definitions WHERE "spaceId" = $1 ORDER BY "createdAt" ASC`,
    [space.id],
  );
  console.log(`sla_definitions rows for SAT_Board: ${policies.length}`);
  for (const p of policies) {
    console.log(` - "${p.name}" | status=${p.status} | dept_name=${p.dept_name ?? '(null = space-wide)'} | startCondition=${JSON.stringify(p.startCondition)} | goals=${JSON.stringify(p.goals)}`);
  }

  const { rows: issues } = await pool.query(
    `SELECT key, "statusId", current_department, "ticketCategory", "createdAt", "resolvedAt"
     FROM issues WHERE "spaceId" = $1 ORDER BY "createdAt" DESC LIMIT 15`,
    [space.id],
  );
  console.log(`\nSample of ${issues.length} most recent SAT_Board issues:`);
  for (const i of issues) {
    console.log(` - ${i.key} | dept=${i.current_department ?? '(none)'} | ticketCategory=${i.ticketCategory ?? '(none)'} | resolvedAt=${i.resolvedAt ?? '(unresolved)'}`);
  }

  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
