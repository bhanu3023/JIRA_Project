// Audit tickets that started in (or passed through) the AI queue and were
// routed to another queue. Prints the AI queue's own setup, then every such
// ticket with anything that looks wrong after the routing:
//   - still sitting in AI although history says it was routed out
//   - current queue's status is still a "Routed to X" / "Waiting for X" label
//   - no status recorded for the queue it's in now
//   - assignee missing, or not a member of the queue it's in now
//   - open ticket whose SLA clock for the current queue isn't running
//   - "Routed to X" target that doesn't match where it actually went
//
// Read-only.
//
// Usage: node check-ai-routing.mjs            (last 60 days)
//        node check-ai-routing.mjs 180        (last 180 days)
//        node check-ai-routing.mjs CF-12345   (one ticket, full detail)

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const AI = 'ai';
const lc = (s) => String(s || '').trim().toLowerCase();
const getCI = (obj, k) => Object.entries(obj || {}).find(([kk]) => lc(kk) === lc(k))?.[1];
const ROUTING = /^(?:waiting\s+for|routed\s+to)\s+(.+)$/i;

async function main() {
  const arg = String(process.argv[2] || '').trim();
  const oneKey = /^[A-Z]+-\d+$/i.test(arg) ? arg.toUpperCase() : null;
  const days = !oneKey && Number(arg) > 0 ? Number(arg) : 60;

  // 1. Every queue named AI, in every space (a second queue with the same
  //    name elsewhere would make status/round-robin lookups ambiguous).
  const { rows: cqRows } = await pool.query(`SELECT space_key, queues FROM custom_queues`);
  const queuesByName = new Map(); // lc name -> [{space_key, q}]
  for (const r of cqRows) for (const q of r.queues || []) {
    const k = lc(q.name);
    if (!queuesByName.has(k)) queuesByName.set(k, []);
    queuesByName.get(k).push({ space_key: r.space_key, q });
  }
  const aiQueues = queuesByName.get(AI) || [];
  console.log(`AI queue(s) found: ${aiQueues.length}`);
  for (const { space_key, q } of aiQueues) {
    console.log(`  space ${space_key}: id ${q.id}, ${q.memberIds?.length ?? 0} member(s), ${q.queueStatuses?.length ?? 0} status(es), dept=${JSON.stringify(q.dept ?? null)}`);
    for (const s of q.queueStatuses || []) console.log(`     ${s.id}  "${s.name}"  ${s.category}`);
  }
  const dupNames = [...queuesByName.entries()].filter(([, v]) => v.length > 1).map(([k, v]) => `${k} (${v.map((x) => x.space_key).join(', ')})`);
  if (dupNames.length) console.log(`\nQueue names used in more than one space: ${dupNames.join('; ')}`);

  // 2. Candidate tickets: started in AI, or any department history touching AI.
  const { rows: tickets } = await pool.query(
    `SELECT i.id, COALESCE(i.cf_key, i.key) AS key, i.original_dept, i.current_department, i.dept_statuses,
            i.dept_sla_log, i."assigneeId", i."resolvedAt", i."createdAt", s.key AS space_key,
            st.category AS global_cat, st.name AS global_status
       FROM issues i JOIN spaces s ON s.id = i."spaceId" LEFT JOIN statuses st ON st.id = i."statusId"
      WHERE ${oneKey ? '(i.key = $1 OR i.cf_key = $1)' : `i."createdAt" > NOW() - ($1 || ' days')::interval`}
        AND (LOWER(TRIM(i.original_dept)) = '${AI}'
             OR EXISTS (SELECT 1 FROM issue_history h WHERE h."issueId" = i.id AND h.field = 'department'
                         AND (LOWER(TRIM(h."oldValue")) = '${AI}' OR LOWER(h."newValue") LIKE '%${AI}%')))
      ORDER BY i."createdAt" DESC`,
    [oneKey || String(days)]
  );
  console.log(`\nTickets ${oneKey ? oneKey : `from the last ${days} days`} that started in or passed through AI: ${tickets.length}`);
  if (!tickets.length) return;

  const ids = tickets.map((t) => t.id);
  const { rows: hist } = await pool.query(
    `SELECT "issueId", "createdAt", "oldValue", "newValue" FROM issue_history
      WHERE "issueId" = ANY($1::text[]) AND field = 'department' ORDER BY "createdAt" ASC`,
    [ids]
  );
  const histBy = {};
  for (const h of hist) (histBy[h.issueId] ??= []).push(h);
  const { rows: users } = await pool.query(
    `SELECT id, "firstName", "lastName" FROM users WHERE id = ANY($1::text[])`,
    [tickets.map((t) => t.assigneeId).filter(Boolean)]
  );
  const uName = Object.fromEntries(users.map((u) => [u.id, `${u.firstName || ''} ${u.lastName || ''}`.trim()]));

  const queueIn = (space, name) => {
    const list = queuesByName.get(lc(name)) || [];
    return list.find((x) => x.space_key === space)?.q || list[0]?.q || null;
  };

  let flagged = 0;
  const tally = {};
  for (const t of tickets) {
    const h = histBy[t.id] || [];
    const routedOut = h.some((x) => lc(x.oldValue) === AI);
    const open = !t.resolvedAt && t.global_cat !== 'done';
    const curStatus = getCI(t.dept_statuses, t.current_department);
    const aiStatus = getCI(t.dept_statuses, 'AI');
    const curQ = queueIn(t.space_key, t.current_department);
    const sla = getCI(t.dept_sla_log, t.current_department);
    const problems = [];

    if (routedOut && lc(t.current_department) === AI && h.length && lc(h[h.length - 1].oldValue) === AI)
      problems.push('history says it left AI, but current_department is still AI');
    if (!curStatus) problems.push(`no status recorded for current queue ${t.current_department}`);
    else if (ROUTING.test(curStatus.name || '')) problems.push(`current queue's status is a routing label "${curStatus.name}" (should be its own status)`);
    if (aiStatus && ROUTING.test(aiStatus.name || '')) {
      const target = lc(aiStatus.name.match(ROUTING)[1]);
      const wentTo = h.filter((x) => lc(x.oldValue) === AI).map((x) => lc(String(x.newValue).replace(/^handed to\s+/i, '').replace(/\s+—.*$/, '')));
      if (wentTo.length && !wentTo.some((w) => w === target || w.startsWith(target)))
        problems.push(`AI status says "${aiStatus.name}" but history says it went to ${wentTo.join(', ')}`);
    }
    if (open) {
      if (!t.assigneeId) problems.push('open and unassigned');
      else if (curQ && Array.isArray(curQ.memberIds) && !curQ.memberIds.includes(t.assigneeId))
        problems.push(`assignee ${uName[t.assigneeId] || t.assigneeId} is not a member of ${t.current_department}`);
      if (!curQ) problems.push(`no queue named "${t.current_department}" found`);
      if (!sla) problems.push(`no SLA clock for ${t.current_department}`);
      else if (sla.status !== 'running' && !/future event/i.test(curStatus?.name || '')) problems.push(`SLA clock for ${t.current_department} is ${sla.status}`);
    }
    if (open !== (curStatus?.category !== 'done') && curStatus)
      problems.push(`global status "${t.global_status}" (${t.global_cat}) disagrees with queue status "${curStatus.name}" (${curStatus.category})`);

    // Group by the kind of problem (quoted names and the specific queue/person stripped).
    for (const p of problems) { const k = p.replace(/"[^"]*"/g, '"…"').replace(/\b(for|of|is|to|named|assignee|queue)\s+[^,(]+?(?=( is| but|,|$|\())/g, '$1 …'); tally[k] = (tally[k] || 0) + 1; }
    if (problems.length || oneKey) {
      flagged += problems.length ? 1 : 0;
      console.log(`\n${t.key}  (space ${t.space_key}, origin ${t.original_dept}, now ${t.current_department}, ${open ? 'OPEN' : 'closed'}, assignee ${t.assigneeId ? uName[t.assigneeId] || t.assigneeId : '-'})`);
      console.log(`   status here: ${curStatus ? `"${curStatus.name}" (${curStatus.category})` : '-'}; AI status: ${aiStatus ? `"${aiStatus.name}"` : '-'}; SLA: ${sla ? sla.status : '-'}`);
      for (const x of h) console.log(`   ${new Date(x.createdAt).toISOString().slice(0, 16)}  ${x.oldValue} -> ${x.newValue}`);
      for (const p of problems) console.log(`   !! ${p}`);
    }
  }
  console.log(`\n${flagged} of ${tickets.length} ticket(s) have at least one problem.`);
  if (Object.keys(tally).length) {
    console.log('By kind:');
    for (const [k, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
  }
}

main().then(() => pool.end()).catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
