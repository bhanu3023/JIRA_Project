// Removes the duplicate comments added by the first version of the Jira
// comment sync (commit f91a686, live for a short time on 2026-12-24).
//
// How a copy is recognised (seen on real data, L2B-2637 / L2B-2640): the old
// migration stored each Jira comment's India time as if it were UTC, so the
// original sits exactly +5h30m from Jira's real time. The sync's copy has
// Jira's real time. A copy is therefore a comment with no author email
// (= came from Jira) that has a twin on the SAME ticket, by the SAME author,
// exactly 5h30m later to the millisecond. Only the copy is deleted; the
// original stays.
//
// Usage:
//   node cleanup-jira-comment-copies.mjs          dry run: lists what would go
//   node cleanup-jira-comment-copies.mjs --apply  deletes them

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const APPLY = process.argv.includes('--apply');

const { rows } = await pool.query(`
  SELECT DISTINCT ON (a.id)
         a.id, i.key, i.cf_key, a."createdAt", a."authorName",
         left(regexp_replace(a.body, '<[^>]+>', ' ', 'g'), 60) AS text
    FROM comments a
    JOIN comments b
      ON b."issueId" = a."issueId"
     AND b.id <> a.id
     AND b."createdAt" = a."createdAt" + INTERVAL '5 hours 30 minutes'
     AND lower(coalesce(b."authorName", '')) = lower(coalesce(a."authorName", ''))
    JOIN issues i ON i.id = a."issueId"
   WHERE a."authorEmail" IS NULL
   ORDER BY a.id`);

const byTicket = new Map();
for (const r of rows) byTicket.set(r.key, (byTicket.get(r.key) || 0) + 1);

console.log(`Duplicate comment copies found: ${rows.length} on ${byTicket.size} ticket(s)\n`);
for (const r of rows.slice(0, 40)) {
  console.log(`  ${r.key} (${r.cf_key || '-'})  ${new Date(r.createdAt).toISOString()}  ${r.authorName || '?'}: ${String(r.text).trim()}`);
}
if (rows.length > 40) console.log(`  ... and ${rows.length - 40} more`);

if (!APPLY) {
  console.log('\nDRY RUN -- nothing deleted. Run again with --apply to delete exactly these.');
} else if (rows.length) {
  // Every deleted row is saved first, so this is fully reversible:
  //   INSERT INTO comments SELECT * FROM comments_dup_backup_20261224;
  const ids = rows.map((r) => r.id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE TABLE IF NOT EXISTS comments_dup_backup_20261224 (LIKE comments INCLUDING ALL)`);
    const saved = await client.query(
      `INSERT INTO comments_dup_backup_20261224 SELECT * FROM comments WHERE id = ANY($1::text[]) ON CONFLICT DO NOTHING`, [ids]);
    const del = await client.query(`DELETE FROM comments WHERE id = ANY($1::text[])`, [ids]);
    await client.query('COMMIT');
    console.log(`\nSaved ${saved.rowCount} row(s) to comments_dup_backup_20261224, deleted ${del.rowCount} duplicate comment(s). Originals kept.`);
    console.log('To undo: INSERT INTO comments SELECT * FROM comments_dup_backup_20261224;');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Failed, nothing deleted:', e.message);
  } finally {
    client.release();
  }
}
await pool.end();
