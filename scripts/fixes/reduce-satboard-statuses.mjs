// SAT_Board (space key "SB") currently has 5 statuses: In Progress, Done,
// Open, InReview, Resolved -- per explicit request, trim it down to just
// Open / In Progress / Resolved. "Done" and "InReview" are being removed:
// any ticket currently sitting on "Done" moves to "Resolved" (same
// category -- done), any ticket on "InReview" moves to "In Progress" (same
// category -- in_progress), any workflow_transitions referencing either
// removed status are dropped, then the two status rows themselves are
// deleted. Dry-run by default; --apply to write.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');

async function main() {
  const { rows: spaceRows } = await pool.query(`SELECT id, key, name FROM spaces WHERE key = 'SB'`);
  const space = spaceRows[0];
  if (!space) { console.log('SAT_Board (key=SB) not found.'); await pool.end(); return; }
  console.log('Space:', space);

  const { rows: statuses } = await pool.query(
    `SELECT id, name, category FROM statuses WHERE "spaceId" = $1`,
    [space.id],
  );
  const byName = (n) => statuses.find((s) => s.name.toLowerCase() === n.toLowerCase());
  const openSt = byName('Open');
  const inProgressSt = byName('In Progress');
  const resolvedSt = byName('Resolved');
  const doneSt = byName('Done');
  const inReviewSt = byName('InReview');

  if (!openSt || !inProgressSt || !resolvedSt) {
    console.log('Could not find all three statuses to keep (Open / In Progress / Resolved) -- aborting.');
    console.log(statuses);
    await pool.end();
    return;
  }
  console.log(`\nKeeping:  Open=${openSt.id}  In Progress=${inProgressSt.id}  Resolved=${resolvedSt.id}`);
  console.log(`Removing: Done=${doneSt?.id ?? '(not found)'}  InReview=${inReviewSt?.id ?? '(not found)'}\n`);

  const toRemove = [doneSt, inReviewSt].filter(Boolean);
  if (!toRemove.length) { console.log('Nothing to remove.'); await pool.end(); return; }

  for (const removedSt of toRemove) {
    const target = removedSt.id === doneSt?.id ? resolvedSt : inProgressSt;
    const { rows: affected } = await pool.query(
      `SELECT key FROM issues WHERE "statusId" = $1`,
      [removedSt.id],
    );
    console.log(`"${removedSt.name}" (${removedSt.id}) -> "${target.name}": ${affected.length} ticket(s)${affected.length ? ' -- ' + affected.map((r) => r.key).join(', ') : ''}`);

    if (!APPLY) continue;
    if (affected.length) {
      if (target.id === resolvedSt.id) {
        await pool.query(
          `UPDATE issues SET "statusId" = $1, "resolvedAt" = COALESCE("resolvedAt", NOW()) WHERE "statusId" = $2`,
          [target.id, removedSt.id],
        );
      } else {
        await pool.query(`UPDATE issues SET "statusId" = $1 WHERE "statusId" = $2`, [target.id, removedSt.id]);
      }
    }
    const { rowCount: txCount } = await pool.query(
      `DELETE FROM workflow_transitions WHERE "fromStatusId" = $1 OR "toStatusId" = $1`,
      [removedSt.id],
    );
    if (txCount) console.log(`  removed ${txCount} workflow_transition row(s) referencing it`);
    await pool.query(`DELETE FROM statuses WHERE id = $1`, [removedSt.id]);
    console.log(`  deleted status "${removedSt.name}"`);
  }

  console.log(APPLY ? '\nApplied.' : '\nDry run only -- re-run with --apply to write.');
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
