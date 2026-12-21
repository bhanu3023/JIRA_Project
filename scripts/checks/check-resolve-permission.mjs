// Why does (or doesn't) a ticket offer "Resolved"? Prints every input to
// the canResolveHere rule used by GET /issues/:key:
//   1. current department == origin department (original_dept), or
//   2. current department is in resolve_override_depts, or
//   3. the assignee is a member of the current department's queue.
// Also prints the department history so a reroute is visible.
//
// Read-only.
//
// Usage: node check-resolve-permission.mjs CF-36317

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const key = String(process.argv[2] || '').trim().toUpperCase();
if (!key) { console.error('Usage: node check-resolve-permission.mjs <TICKET-KEY>'); process.exit(1); }

const lc = (s) => String(s || '').trim().toLowerCase();
const name = (u) => (u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : '(none)');

async function main() {
  const { rows: [t] } = await pool.query(
    `SELECT i.id, i.key, i.cf_key, i.type, i.original_dept, i.current_department, i.resolve_override_depts,
            i.dept_statuses, i."assigneeId", i."reporterId", s.key AS space_key
       FROM issues i JOIN spaces s ON s.id = i."spaceId"
      WHERE i.key = $1 OR i.cf_key = $1 LIMIT 1`,
    [key]
  );
  if (!t) { console.log(`${key}: not found.`); return; }

  const { rows: users } = await pool.query(
    `SELECT id, "firstName", "lastName" FROM users WHERE id = ANY($1::text[])`,
    [[t.assigneeId, t.reporterId].filter(Boolean)]
  );
  const byId = Object.fromEntries(users.map((u) => [u.id, u]));

  const { rows: hist } = await pool.query(
    `SELECT "createdAt", "oldValue", "newValue" FROM issue_history
      WHERE "issueId" = $1 AND field = 'department' ORDER BY "createdAt" ASC`,
    [t.id]
  );
  const origin = t.original_dept || hist[0]?.oldValue || t.current_department || null;

  const { rows: [cq] } = await pool.query(`SELECT queues FROM custom_queues WHERE space_key = $1`, [t.space_key]);
  const queues = cq?.queues || [];
  const curQueue = queues.find((q) => lc(q.name) === lc(t.current_department));
  const originQueue = queues.find((q) => lc(q.name) === lc(origin));
  const inQueue = (q, uid) => !!(q && uid && Array.isArray(q.memberIds) && q.memberIds.includes(uid));

  const overrides = Array.isArray(t.resolve_override_depts) ? t.resolve_override_depts : [];
  const r1 = !t.current_department || lc(t.current_department) === lc(origin);
  const r2 = overrides.some((d) => lc(d) === lc(t.current_department));
  const r3 = inQueue(curQueue, t.assigneeId);

  console.log(`Ticket            : ${t.cf_key || t.key} (type ${t.type}, space ${t.space_key})`);
  console.log(`Reporter          : ${name(byId[t.reporterId])}  -- member of ${t.current_department} queue: ${inQueue(curQueue, t.reporterId)}; of origin (${origin}) queue: ${inQueue(originQueue, t.reporterId)}`);
  console.log(`Assignee          : ${name(byId[t.assigneeId])}  -- member of ${t.current_department} queue: ${r3}`);
  console.log(`original_dept     : ${t.original_dept ?? '(null)'}`);
  console.log(`Origin used       : ${origin}`);
  console.log(`Current dept      : ${t.current_department}`);
  console.log(`Current status    : ${JSON.stringify(Object.entries(t.dept_statuses || {}).find(([k]) => lc(k) === lc(t.current_department))?.[1] || null)}`);
  console.log(`Overrides         : ${JSON.stringify(overrides)}`);
  console.log(`Current queue found: ${!!curQueue}${curQueue ? `, ${curQueue.memberIds?.length ?? 0} member(s)` : ''}`);
  console.log(`\nDepartment history:`);
  if (!hist.length) console.log('  (none -- never moved)');
  for (const h of hist) console.log(`  ${new Date(h.createdAt).toISOString()}  ${h.oldValue ?? '(none)'} -> ${h.newValue ?? '(none)'}`);
  console.log(`\nRule 1 current == origin       : ${r1}`);
  console.log(`Rule 2 override for current    : ${r2}`);
  console.log(`Rule 3 assignee in current queue: ${r3}`);
  console.log(`=> Permission to resolve: ${r1 || r2 || r3 ? 'YES' : 'NO'}`);

  // What the ticket page's status dropdown is actually built from: the
  // current queue's own status list, narrowed to the workflow's transitions
  // out of the current status (if it has any from it).
  if (curQueue) {
    const sts = Array.isArray(curQueue.queueStatuses) ? curQueue.queueStatuses : [];
    const trs = (Array.isArray(curQueue.queueTransitions) ? curQueue.queueTransitions : [])
      .map((x) => ({ from: x.fromStatusId ?? x.from, to: x.toStatusId ?? x.to }));
    const cur = Object.entries(t.dept_statuses || {}).find(([k]) => lc(k) === lc(t.current_department))?.[1] || {};
    console.log(`\n${t.current_department} queue statuses (${sts.length}):`);
    for (const s of sts) console.log(`  ${s.id}  "${s.name}"  category=${s.category}`);
    if (!sts.length) console.log(`  (none -- statusIds: ${JSON.stringify(curQueue.statusIds || [])})`);
    console.log(`Transitions: ${trs.length}`);
    const fromCur = trs.filter((x) => x.from === cur.id);
    console.log(`Transitions out of current status id ${cur.id}: ${fromCur.length}`);
    const byId = Object.fromEntries(sts.map((s) => [s.id, s]));
    const pool2 = fromCur.length ? fromCur.map((x) => byId[x.to]).filter(Boolean) : sts;
    const offered = pool2.filter((s) => s.id !== cur.id && lc(s.name) !== lc(cur.name));
    console.log(`Dropdown would offer: ${offered.map((s) => `"${s.name}"(${s.category})`).join(', ') || '(nothing)'}`);
    const anyDone = offered.some((s) => s.category === 'done');
    console.log(`=> A done/Resolved option in the dropdown: ${anyDone && (r1 || r2 || r3) ? 'YES' : 'NO'}`);
  }
}

main().then(() => pool.end()).catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
