// AI queue setup fixes (found by scripts/checks/check-ai-queue.mjs):
//   1. Add a "Routed to Pre-Sales-Team" status -- every other active queue
//      can route there, AI couldn't.
//   2. Remove deactivated users from the AI queue's members / admins.
// Existing statuses and active members are untouched. Safe to re-run.
//
// Dry run by default:  node fix-ai-queue-setup.mjs
// Write:               node fix-ai-queue-setup.mjs --apply

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');
const QUEUE = 'AI';
const lc = (s) => String(s || '').trim().toLowerCase();

async function main() {
  const { rows } = await pool.query(`SELECT space_key, queues FROM custom_queues`);
  const row = rows.find((r) => (r.queues || []).some((q) => lc(q.name) === lc(QUEUE)));
  if (!row) { console.log(`No ${QUEUE} queue found.`); return; }
  const queues = row.queues;
  const q = queues.find((x) => lc(x.name) === lc(QUEUE));
  let changed = false;

  // 1. Routing status to Pre-Sales-Team (only if that queue exists on this board).
  const target = queues.find((x) => lc(x.name) === 'pre-sales-team');
  const statuses = Array.isArray(q.queueStatuses) ? q.queueStatuses : [];
  const hasRoute = statuses.some((s) => /^(?:waiting\s+for|routed\s+to)\s+pre-sales-team$/i.test(String(s.name || '').trim()));
  if (!target) console.log('Pre-Sales-Team queue not on this board -- skipping the routing status.');
  else if (hasRoute) console.log('AI already has "Routed to Pre-Sales-Team".');
  else {
    // Same colour/category as AI's other "Routed to" statuses; placed before Resolved.
    const sibling = statuses.find((s) => /^routed\s+to\s+/i.test(String(s.name || '')));
    const resolvedIdx = statuses.findIndex((s) => s.category === 'done');
    const entry = {
      id: 'qst_ai_routed_presalesteam',
      name: 'Routed to Pre-Sales-Team',
      color: sibling?.color || '#6B7280',
      category: sibling?.category || 'in_progress',
    };
    // Keep existing order values; slot the new one just before Resolved
    // (shift Resolved and anything after it down by one).
    const resolvedOrder = resolvedIdx >= 0 ? Number(statuses[resolvedIdx].order) : NaN;
    if (resolvedIdx >= 0 && !Number.isNaN(resolvedOrder)) {
      for (const s of statuses) if (Number(s.order) >= resolvedOrder) s.order = Number(s.order) + 1;
      entry.order = resolvedOrder;
    } else {
      entry.order = statuses.reduce((m, s) => Math.max(m, Number(s.order) || 0), 0) + 1;
    }
    if (resolvedIdx >= 0) statuses.splice(resolvedIdx, 0, entry); else statuses.push(entry);
    q.queueStatuses = statuses;
    console.log(`Will add status "Routed to Pre-Sales-Team" (${entry.category}) to AI.`);
    changed = true;
  }

  // 2. Deactivated members / admins.
  const ids = [...new Set([...(q.memberIds || []), ...(q.adminIds || [])])];
  const { rows: users } = await pool.query(
    `SELECT id, "firstName", "lastName", "isActive" FROM users WHERE id = ANY($1::text[])`, [ids]
  );
  const inactive = users.filter((u) => u.isActive === false);
  if (!inactive.length) console.log('No deactivated users in the AI queue.');
  for (const u of inactive) console.log(`Will remove deactivated user ${`${u.firstName} ${u.lastName}`.trim()} from AI.`);
  if (inactive.length) {
    const drop = new Set(inactive.map((u) => u.id));
    q.memberIds = (q.memberIds || []).filter((id) => !drop.has(id));
    if (Array.isArray(q.adminIds)) q.adminIds = q.adminIds.filter((id) => !drop.has(id));
    changed = true;
  }

  if (changed && APPLY) {
    await pool.query(`UPDATE custom_queues SET queues = $1::jsonb, updated_at = NOW() WHERE space_key = $2`, [JSON.stringify(queues), row.space_key]);
    console.log('\nApplied.');
  } else {
    console.log(changed ? '\nDry run only. Re-run with --apply to write.' : '\nNothing to change.');
  }
}

main().then(() => pool.end()).catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
