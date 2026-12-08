// Log the 9 confirmed bug fixes shipped Dec 1-8, 2026 as tickets in the
// "SAT Board" space, each backdated to the exact moment the fix was
// committed (so the ticket's history reflects when the work actually
// happened, not today). Each ticket is created already Resolved, with a
// "created" history row and a short worklog entry recording the fix.
// Dry-run by default; --apply to write. Requires ADMIN_EMAIL env var.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
if (!ADMIN_EMAIL) {
  console.log('Set ADMIN_EMAIL=<your email> before running this script.');
  process.exit(1);
}

// summary + ISO timestamp taken directly from each commit's own author date
const BUG_FIXES = [
  { summary: 'Sanity SLA: fix broken merge', at: '2026-12-01T16:31:33+05:30' },
  { summary: 'Ticket Worklog: return every entry in the selected date range', at: '2026-12-01T19:33:01+05:30' },
  { summary: 'Fix low-contrast dark mode', at: '2026-12-02T16:47:17+05:30' },
  { summary: 'Fix three more dark-mode gaps: inline styles, opacity modifiers, group-hover', at: '2026-12-02T16:56:02+05:30' },
  { summary: 'Fix unreadable pasted rich text in dark mode (description/comments)', at: '2026-12-02T20:57:22+05:30' },
  { summary: 'Fix worklog time showing 5:30 AM', at: '2026-12-07T19:23:40+05:30' },
  { summary: "Reporter/assignee can always change their own ticket's status", at: '2026-12-08T11:28:05+05:30' },
  { summary: 'Fix race condition creating duplicate tickets from the same inbound email', at: '2026-12-08T12:24:18+05:30' },
  { summary: 'Broaden email reply/forward thread-matching to catch delayed replies', at: '2026-12-08T12:35:26+05:30' },
];

function rid() {
  return 'id_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

async function main() {
  const { rows: adminRows } = await pool.query(
    `SELECT id, "firstName", "lastName", email FROM users WHERE lower(email) = lower($1) LIMIT 1`,
    [ADMIN_EMAIL],
  );
  if (!adminRows.length) {
    console.log(`Admin user not found for ${ADMIN_EMAIL} -- aborting.`);
    await pool.end();
    process.exit(1);
  }
  const admin = adminRows[0];
  const adminName = `${admin.firstName || ''} ${admin.lastName || ''}`.trim() || admin.email;
  console.log(`Acting as: ${adminName} <${admin.email}>\n`);

  const { rows: spaceRows } = await pool.query(
    `SELECT id, key, name FROM spaces WHERE key ILIKE '%SAT%' OR name ILIKE '%SAT%'`,
  );
  if (spaceRows.length !== 1) {
    console.log(spaceRows.length === 0 ? 'No space found matching "SAT".' : 'Multiple spaces match "SAT" -- be more specific:');
    for (const s of spaceRows) console.log(`  ${s.name} (key=${s.key})`);
    await pool.end();
    process.exit(1);
  }
  const space = spaceRows[0];
  console.log(`Space: ${space.name} (${space.key})\n`);

  const { rows: statusRows } = await pool.query(
    `SELECT id, name, category FROM statuses WHERE "spaceId" = $1 ORDER BY "order" ASC`,
    [space.id],
  );
  const doneStatus = statusRows.find((s) => s.category === 'done' && /resolved/i.test(s.name))
    || statusRows.find((s) => s.category === 'done' && /done/i.test(s.name))
    || statusRows.find((s) => s.category === 'done')
    || statusRows[0];
  if (!doneStatus) {
    console.log('No statuses found for this space.');
    await pool.end();
    process.exit(1);
  }
  console.log(`Will set status: "${doneStatus.name}"\n`);

  const { rows: existing } = await pool.query(`SELECT key FROM issues WHERE "spaceId" = $1`, [space.id]);
  const maxNum = existing.reduce((max, i) => {
    const n = parseInt(i.key.split('-').pop() || '0', 10);
    return n > max ? n : max;
  }, 0);
  const prefixCounts = {};
  for (const i of existing) {
    const p = i.key.split('-').slice(0, -1).join('-');
    if (p) prefixCounts[p] = (prefixCounts[p] || 0) + 1;
  }
  const dominant = Object.entries(prefixCounts).sort((a, b) => b[1] - a[1])[0];
  const keyPrefix = dominant ? dominant[0] : space.key;

  let nextNum = maxNum + 1;
  for (const fix of BUG_FIXES) {
    const issueKey = `${keyPrefix}-${nextNum}`;
    if (!APPLY) {
      console.log(`[dry-run] would create ${issueKey} "${fix.summary}" createdAt=${fix.at} status="${doneStatus.name}"`);
      nextNum++;
      continue;
    }

    const id = rid();
    const cfRes = await pool.query(`SELECT nextval('cf_key_seq') AS n`);
    const cfKey = `CF-${cfRes.rows[0].n}`;

    await pool.query(
      `INSERT INTO issues (id, key, cf_key, summary, type, priority, "spaceId", "statusId", "reporterId", "createdAt", "updatedAt", "resolvedAt", labels)
       VALUES ($1, $2, $3, $4, 'bug', 'medium', $5, $6, $7, $8::timestamptz, $8::timestamptz, $8::timestamptz, '{}')`,
      [id, issueKey, cfKey, fix.summary, space.id, doneStatus.id, admin.id, fix.at],
    );
    await pool.query(
      `INSERT INTO issue_history (id, "issueId", field, "oldValue", "newValue", "authorName", "authorEmail", "createdAt")
       VALUES ($1, $2, 'created', NULL, $3, $4, $5, $6)`,
      [rid(), id, `Issue created by ${adminName}`, adminName, admin.email, fix.at],
    );
    await pool.query(
      `INSERT INTO issue_worklogs (id, "issueId", department, "timeSpentMinutes", description, "workDate", "authorId", "authorName", "authorEmail", "createdAt")
       VALUES ($1, $2, $3, 5, 'Fixed and verified', $4::timestamptz, $5, $6, $7, $4::timestamptz)`,
      [rid(), id, space.key, fix.at, admin.id, adminName, admin.email],
    );
    console.log(`Created ${issueKey} (${cfKey}) "${fix.summary}"`);
    nextNum++;
  }

  if (APPLY) {
    await pool.query(`UPDATE spaces SET "issueCount" = "issueCount" + $1 WHERE id = $2`, [BUG_FIXES.length, space.id]);
  }

  console.log(APPLY ? `\nApplied -- ${BUG_FIXES.length} ticket(s) created.` : `\nDry run only -- re-run with --apply to write.`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
