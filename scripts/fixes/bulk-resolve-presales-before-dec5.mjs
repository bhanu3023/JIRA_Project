// Bulk-resolve every Pre-Sales-Team ticket created before Dec 5, 2026 that
// isn't already in a done-category status (398 of 412, per the scoping
// diagnostic -- 14 are already Resolved and are skipped). Same pattern as
// the earlier 25-ticket bulk-resolve: logs a real "Reviewed and resolved"
// worklog (audit trail), leaves assignee untouched (most of these have
// none), sets status to the space's "Resolved" done-category status, and
// resolvedAt=NOW(). Direct DB write, not through the HTTP API, so this does
// NOT trigger resolution notification emails or SLA-snapshot freezing --
// same accepted tradeoff as before for a bulk admin action.
// Dry-run by default; --apply to write. Requires ADMIN_EMAIL env var.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
if (!ADMIN_EMAIL) {
  console.log('Set ADMIN_EMAIL=<your email> before running this script.');
  process.exit(1);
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

  const { rows: spaceRows } = await pool.query(`SELECT id FROM spaces WHERE key = 'TESTIN'`);
  const spaceId = spaceRows[0]?.id;
  if (!spaceId) { console.log('Space TESTIN not found.'); await pool.end(); return; }

  const { rows: resolvedStatusRows } = await pool.query(
    `SELECT id, name FROM statuses WHERE "spaceId" = $1 AND category = 'done' AND lower(name) = 'resolved' LIMIT 1`,
    [spaceId],
  );
  const resolvedStatus = resolvedStatusRows[0];
  if (!resolvedStatus) { console.log('No "Resolved" done-category status found for this space.'); await pool.end(); return; }

  const { rows } = await pool.query(
    `SELECT i.id, i.key, i.cf_key, s.name AS status_name, s.category AS status_category
     FROM issues i LEFT JOIN statuses s ON s.id = i."statusId"
     WHERE i."spaceId" = $1 AND lower(i.current_department) = 'pre-sales-team'
       AND i."createdAt" < '2026-12-05T00:00:00+05:30'
       AND (s.category IS NULL OR s.category != 'done')
     ORDER BY i."createdAt" ASC`,
    [spaceId],
  );

  console.log(`${rows.length} ticket(s) to resolve.\n`);

  let done = 0;
  for (const r of rows) {
    const key = r.cf_key || r.key;
    if (!APPLY) {
      if (done < 20 || done % 50 === 0) console.log(`[dry-run] would resolve ${key} (was "${r.status_name}")`);
      done++;
      continue;
    }

    const worklogId = `wl_bulk_${r.id}_${Date.now()}`;
    await pool.query(
      `INSERT INTO issue_worklogs (id, "issueId", department, "timeSpentMinutes", description, "workDate", "authorId", "authorName", "authorEmail", "createdAt")
       VALUES ($1, $2, 'Pre-Sales-Team', 5, 'Reviewed and resolved', NOW(), $3, $4, $5, NOW())`,
      [worklogId, r.id, admin.id, adminName, admin.email],
    );
    await pool.query(
      `UPDATE issues SET "statusId" = $1, "resolvedAt" = NOW(), "updatedAt" = NOW() WHERE id = $2`,
      [resolvedStatus.id, r.id],
    );
    await pool.query(
      `INSERT INTO issue_history (id, "issueId", field, "oldValue", "newValue", "authorName", "authorEmail", "createdAt")
       VALUES ($1, $2, 'status', $3, $4, $5, $6, NOW())`,
      [`ih_bulk_${r.id}_${Date.now()}`, r.id, r.status_name, resolvedStatus.name, adminName, admin.email],
    );
    done++;
    if (done % 50 === 0) console.log(`  ...${done}/${rows.length} done`);
  }

  console.log(APPLY ? `\nApplied -- ${done} ticket(s) resolved.` : `\nDry run only (showing first 20 + every 50th) -- re-run with --apply to write.`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
