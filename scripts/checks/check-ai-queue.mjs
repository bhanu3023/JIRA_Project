// Whole-queue health check for the AI queue, side by side with every other
// queue on the same board, so anything AI is missing stands out:
//   - members / admins, statuses, which queues it can route to
//   - which other queues can route TO AI ("Routed to AI" status)
//   - round-robin setup (rr_config): is AI there, active agents, agents who
//     aren't queue members (routing would assign them)
//   - SLA policy for the department
//   - all AI tickets (any age): open / unassigned / assignee not a member /
//     stuck on a routing label / no running SLA
//
// Read-only.  Usage: node check-ai-queue.mjs [QUEUE_NAME]   (default AI)

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const NAME = String(process.argv[2] || 'AI').trim();
const lc = (s) => String(s || '').trim().toLowerCase();
const getCI = (obj, k) => Object.entries(obj || {}).find(([kk]) => lc(kk) === lc(k))?.[1];
const ROUTING = /^(?:waiting\s+for|routed\s+to)\s+(.+)$/i;

async function main() {
  const { rows: cqRows } = await pool.query(`SELECT space_key, queues FROM custom_queues`);
  const home = cqRows.find((r) => (r.queues || []).some((q) => lc(q.name) === lc(NAME)));
  if (!home) { console.log(`No queue named ${NAME}.`); return; }
  const spaceKey = home.space_key;
  const queues = home.queues || [];
  const { rows: [space] } = await pool.query(`SELECT id, name FROM spaces WHERE key = $1`, [spaceKey]);
  const { rows: users } = await pool.query(`SELECT id, "firstName", "lastName", "isActive" FROM users`);
  const uById = Object.fromEntries(users.map((u) => [u.id, u]));
  const uName = (id) => (uById[id] ? `${uById[id].firstName || ''} ${uById[id].lastName || ''}`.trim() : `(unknown ${id})`);

  // Round robin + SLA for every queue on the board.
  const { rows: [rr] } = await pool.query(`SELECT departments FROM rr_config WHERE space_id = $1`, [space.id]);
  const rrDepts = rr?.departments || [];
  const { rows: pols } = await pool.query(
    `SELECT * FROM sla_definitions WHERE "spaceId" = $1`, [space.id]
  );

  console.log(`Board ${spaceKey} (${space.name}) -- ${queues.length} queue(s). Checking "${NAME}".\n`);
  console.log('Queue                     Members Admins Statuses  RR(active/total)  SLA policy   Routes to');
  for (const q of queues) {
    const rrd = rrDepts.find((d) => lc(d.name) === lc(q.name));
    const act = rrd ? (rrd.agents || []).filter((a) => a.isActive !== false).length : 0;
    const pol = pols.filter((p) => lc(p.dept_name) === lc(q.name) && p.status === 'active');
    const routes = (q.queueStatuses || []).map((s) => (String(s.name || '').match(ROUTING) || [])[1]).filter(Boolean);
    console.log(
      `${(lc(q.name) === lc(NAME) ? '> ' : '  ') + String(q.name).padEnd(24)}`
      + `${String(q.memberIds?.length ?? 0).padStart(7)} ${String(q.adminIds?.length ?? 0).padStart(6)} ${String(q.queueStatuses?.length ?? 0).padStart(8)}  `
      + `${(rrd ? `${act}/${(rrd.agents || []).length}` : 'NOT SET').padEnd(16)}  ${(pol.length ? `${pol.length} active` : 'NONE').padEnd(11)}  ${routes.join(', ') || '-'}`
    );
  }

  const ai = queues.find((q) => lc(q.name) === lc(NAME));
  const problems = [];
  const note = (s) => { problems.push(s); };

  // Members
  console.log(`\n${NAME} members:`);
  for (const id of ai.memberIds || []) console.log(`  ${uName(id)}${uById[id]?.isActive === false ? '  (DEACTIVATED)' : ''}${(ai.adminIds || []).includes(id) ? '  [queue admin]' : ''}`);
  if (!(ai.memberIds || []).length) note('AI queue has no members');
  for (const id of ai.memberIds || []) if (uById[id]?.isActive === false) note(`member ${uName(id)} is deactivated`);

  // Routing out of AI: every target must be a real queue on this board.
  const names = new Set(queues.map((q) => lc(q.name)));
  for (const s of ai.queueStatuses || []) {
    const m = String(s.name || '').match(ROUTING);
    if (m && !names.has(lc(m[1]))) note(`AI status "${s.name}" points to "${m[1]}", which is not a queue on this board`);
  }
  const otherNames = queues.filter((q) => lc(q.name) !== lc(NAME) && (q.memberIds?.length ?? 0) > 0).map((q) => q.name);
  const aiTargets = new Set((ai.queueStatuses || []).map((s) => lc((String(s.name || '').match(ROUTING) || [])[1])).filter(Boolean));
  const notRoutable = otherNames.filter((n) => !aiTargets.has(lc(n)));
  console.log(`\n${NAME} can route to: ${[...aiTargets].join(', ') || '(nothing)'}`);
  console.log(`Active queues ${NAME} can NOT route to: ${notRoutable.join(', ') || '(none)'}`);

  // Routing into AI
  const canRouteToAI = queues.filter((q) => (q.queueStatuses || []).some((s) => lc((String(s.name || '').match(ROUTING) || [])[1]) === lc(NAME))).map((q) => q.name);
  console.log(`Queues that can route TO ${NAME}: ${canRouteToAI.join(', ') || '(none)'}`);

  // Round robin for AI and for every target AI routes to
  const rrCheck = (qName) => {
    const q = queues.find((x) => lc(x.name) === lc(qName));
    const rrd = rrDepts.find((d) => lc(d.name) === lc(qName));
    if (!q) return;
    if (!rrd) { note(`round robin not set up for ${q.name} -- tickets routed there arrive unassigned`); return; }
    const active = (rrd.agents || []).filter((a) => a.isActive !== false);
    if (!active.length) note(`round robin for ${q.name} has no active agents -- tickets routed there arrive unassigned`);
    for (const a of active) {
      if (!(q.memberIds || []).includes(a.userId)) note(`round robin for ${q.name} includes ${a.name || uName(a.userId)}, who is not a ${q.name} queue member`);
      if (uById[a.userId]?.isActive === false) note(`round robin for ${q.name} includes deactivated user ${a.name || uName(a.userId)}`);
    }
  };
  rrCheck(NAME);
  for (const t of aiTargets) rrCheck(t);

  // SLA
  if (!pols.some((p) => lc(p.dept_name) === lc(NAME) && p.status === 'active')) note(`no active SLA policy for ${NAME} -- AI tickets have no SLA clock`);

  // All tickets currently in AI (any age)
  const { rows: tickets } = await pool.query(
    `SELECT COALESCE(i.cf_key, i.key) AS key, i."assigneeId", i.dept_statuses, i.dept_sla_log, i."resolvedAt", st.category AS cat
       FROM issues i LEFT JOIN statuses st ON st.id = i."statusId"
      WHERE i."spaceId" = $1 AND LOWER(TRIM(i.current_department)) = $2`,
    [space.id, lc(NAME)]
  );
  const open = tickets.filter((t) => !t.resolvedAt && t.cat !== 'done');
  console.log(`\nTickets currently in ${NAME}: ${tickets.length} (${open.length} open)`);
  const bad = { unassigned: [], notMember: [], routingLabel: [], noStatus: [], slaNotRunning: [] };
  for (const t of open) {
    const st = getCI(t.dept_statuses, NAME);
    const sla = getCI(t.dept_sla_log, NAME);
    if (!t.assigneeId) bad.unassigned.push(t.key);
    else if (!(ai.memberIds || []).includes(t.assigneeId)) bad.notMember.push(`${t.key} (${uName(t.assigneeId)})`);
    if (!st) bad.noStatus.push(t.key);
    else if (ROUTING.test(st.name || '')) bad.routingLabel.push(`${t.key} "${st.name}"`);
    if (!sla || sla.status !== 'running') bad.slaNotRunning.push(`${t.key} (${sla ? sla.status : 'none'})`);
  }
  const show = (label, list) => { if (list.length) { note(`${list.length} open AI ticket(s) ${label}`); console.log(`  ${label}: ${list.join(', ')}`); } };
  show('unassigned', bad.unassigned);
  show('assigned to someone not in the AI queue', bad.notMember);
  show('with no AI status recorded', bad.noStatus);
  show('still showing a routing label but sitting in AI', bad.routingLabel);
  show('with no running SLA clock', bad.slaNotRunning);

  console.log(`\n=== ${problems.length ? `${problems.length} problem(s) found` : 'No problems found'} ===`);
  for (const p of problems) console.log(`  !! ${p}`);
}

main().then(() => pool.end()).catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
