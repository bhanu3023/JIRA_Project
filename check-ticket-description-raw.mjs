// Read-only: dump the EXACT raw bytes of one issue's description (and
// comments, for good measure) via JSON.stringify, so escaped HTML entities
// (&lt;/&gt;/&quot;) show up unambiguously distinct from real `<`/`>` bytes --
// a plain console.log of the string would print both identically.
// Usage: node check-ticket-description-raw.mjs CF-12345
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const key = process.argv[2];
  if (!key) { console.log('Usage: node check-ticket-description-raw.mjs CF-12345'); await pool.end(); return; }

  const { rows } = await pool.query(
    `SELECT id, key, summary, description FROM issues WHERE key = $1`,
    [key.toUpperCase()],
  );
  const issue = rows[0];
  if (!issue) { console.log(`${key} not found.`); await pool.end(); return; }

  console.log(`=== ${issue.key}: ${issue.summary} ===`);
  console.log('\n--- description (JSON.stringify, so &lt; vs < is unambiguous) ---');
  console.log(JSON.stringify(issue.description));

  const { rows: comments } = await pool.query(
    `SELECT id, body, "createdAt" FROM comments WHERE "issueId" = $1 ORDER BY "createdAt" ASC`,
    [issue.id],
  );
  console.log(`\n--- ${comments.length} comment(s) ---`);
  for (const c of comments) {
    console.log(`\n[${c.createdAt.toISOString()}]`);
    console.log(JSON.stringify(c.body));
  }

  await pool.end();
}

main().catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
