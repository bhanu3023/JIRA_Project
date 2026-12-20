// Follow-up to create-bugfix-log-tickets.mjs: for the 9 bug-fix tickets
// just created in SAT_Board (CF-36081..CF-36089), assign them to the admin,
// set resolvedAt = createdAt + 30 minutes, fill in the Root Cause / Fix
// Description fields (the Bug ticket type's own fields, shown in the UI --
// not the generic description column) with the real fix, and add a
// "Completed" comment timestamped a few minutes before resolvedAt.
// Dry-run by default; --apply to write. Requires ADMIN_EMAIL env var.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
if (!ADMIN_EMAIL) {
  console.log('Set ADMIN_EMAIL=<your email> before running this script.');
  process.exit(1);
}

const TICKETS = [
  {
    key: 'CF-36081',
    rootCause: 'A broken merge left the Sanity SLA logic in an inconsistent state, and there was no warning before a Sanity SLA breach.',
    fixDescription: 'Fixed the logic broken by the merge and added a 1-hour-before-breach warning for the QA (6h) and Dev (3h) policies.',
  },
  {
    key: 'CF-36082',
    rootCause: 'The Worklog view was silently dropping some entries instead of returning every worklog logged within the selected date range.',
    fixDescription: 'Fixed the date-range query so all worklog entries in range are returned.',
  },
  {
    key: 'CF-36083',
    rootCause: 'Several low-contrast text/background combinations in dark mode made parts of the UI hard to read.',
    fixDescription: 'Adjusted the colors so text stays readable against its background in dark mode.',
  },
  {
    key: 'CF-36084',
    rootCause: "The Priority badge used inline styles that never switched themes, Tailwind opacity-modifier backgrounds (e.g. bg-gray-50/60) weren't covered by the dark-mode stylesheet, and table row hover states stayed light instead of dark.",
    fixDescription: 'Fixed all three: themed the Priority badge, added dark-mode rules for opacity-modifier backgrounds, and darkened table row hover states.',
  },
  {
    key: 'CF-36085',
    rootCause: 'Pasted rich-text content (ticket descriptions and comments copied from Outlook/Word) became unreadable in dark mode -- light text on a light highlight with no way for the theme to override it.',
    fixDescription: 'Pinned pasted rich content to a consistent light "paper" appearance regardless of theme.',
  },
  {
    key: 'CF-36086',
    rootCause: 'Worklog entries were displaying an incorrect time (showing 5:30 AM) due to a timezone conversion bug when formatting the stored UTC time for display.',
    fixDescription: 'Fixed the UTC-to-local conversion so the correct time displays.',
  },
  {
    key: 'CF-36087',
    rootCause: "A ticket's own reporter or assignee was blocked from changing its status once it moved into another department's queue, even though they created or owned it.",
    fixDescription: 'Fixed the department-queue lock so the reporter or assignee can always change status on their own ticket.',
  },
  {
    key: 'CF-36088',
    rootCause: 'When the same inbound email was processed twice nearly simultaneously, both requests passed the duplicate check before either had recorded it as handled, so each created its own separate ticket.',
    fixDescription: 'Fixed by atomically claiming the message before creating anything, so only one ticket is ever created per email.',
  },
  {
    key: 'CF-36089',
    rootCause: 'Delayed replies or forwards that didn\'t carry a "Re:" prefix, or had lost their email threading headers, fell through every match check and created a brand new ticket instead of being added as a comment on the original.',
    fixDescription: 'Broadened the matching to catch these cases by normalized subject + same sender.',
  },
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

  for (const t of TICKETS) {
    const { rows } = await pool.query(`SELECT id, key, "createdAt" FROM issues WHERE key = $1 LIMIT 1`, [t.key]);
    if (!rows.length) {
      console.log(`${t.key}: NOT FOUND -- skipping`);
      continue;
    }
    const issue = rows[0];
    const createdAt = new Date(issue.createdAt);
    const resolvedAt = new Date(createdAt.getTime() + 30 * 60 * 1000);
    const commentAt = new Date(resolvedAt.getTime() - 5 * 60 * 1000);

    if (!APPLY) {
      console.log(`[dry-run] ${t.key}: assignee=${adminName}, resolvedAt=${resolvedAt.toISOString()}, comment "Completed" at ${commentAt.toISOString()}`);
      continue;
    }

    await pool.query(
      `UPDATE issues SET "assigneeId" = $1, "rootCause" = $2, "fixDescription" = $3, "resolvedAt" = $4::timestamptz, "updatedAt" = $4::timestamptz WHERE id = $5`,
      [admin.id, t.rootCause, t.fixDescription, resolvedAt.toISOString(), issue.id],
    );
    await pool.query(
      `INSERT INTO comments (id, body, "issueId", "authorId", "authorName", "authorEmail", "createdAt", "updatedAt")
       VALUES ($1, 'Completed', $2, $3, $4, $5, $6::timestamptz, $6::timestamptz)`,
      [rid(), issue.id, admin.id, adminName, admin.email, commentAt.toISOString()],
    );
    console.log(`Updated ${t.key}: assignee=${adminName}, resolvedAt=${resolvedAt.toISOString()}, comment added at ${commentAt.toISOString()}`);
  }

  console.log(APPLY ? '\nApplied.' : '\nDry run only -- re-run with --apply to write.');
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
