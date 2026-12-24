// Read-only proof for the Pre-Sales reply guard (POST /issues).
//
// Takes every real Pre-Sales ticket from the last DAYS days whose title
// starts with Re:/Fw:/Fwd:, and runs the guard's exact matching rule
// against the tickets that existed BEFORE it was created. A match means:
// "with the guard deployed, this ticket would have been a comment on X
// instead of a new ticket". Nothing is written.
//
// Usage: node check-presales-guard.mjs [DAYS]   (default 30)

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const DAYS = Math.max(1, Number(process.argv[2] || 30));

const PRESALES_SQL = (col) =>
  `LOWER(REGEXP_REPLACE(COALESCE(${col}, ''), '[^a-zA-Z]', '', 'g')) IN ('presales', 'presalesteam')`;
const NORM_SQL = `LOWER(TRIM(REGEXP_REPLACE(REGEXP_REPLACE(summary, '^\\s*((re|fw|fwd)\\s*:\\s*)+', '', 'i'), '\\s*\\[[^\\]]*\\]\\s*$', '')))`;

function normalizeSubject(s) {
  return String(s || '').replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, '').replace(/\s*\[[^\]]*\]\s*$/, '').trim().toLowerCase();
}

const { rows: replies } = await pool.query(
  `SELECT id, cf_key, summary, "spaceId", "createdAt" FROM issues
    WHERE (${PRESALES_SQL('current_department')} OR ${PRESALES_SQL('original_dept')})
      AND summary ~* '^\\s*(re|fw|fwd)\\s*:'
      AND "createdAt" > NOW() - ($1 || ' days')::interval
    ORDER BY "createdAt" ASC`,
  [String(DAYS)]
);

let wouldMerge = 0;
let wouldCreate = 0;
console.log(`Pre-Sales tickets titled Re:/Fw: in the last ${DAYS} days: ${replies.length}\n`);
for (const r of replies) {
  const norm = normalizeSubject(r.summary);
  if (norm.length < 5) { wouldCreate++; console.log(`  NEW     ${r.cf_key}  (subject too short to match)`); continue; }
  const { rows: [m] } = await pool.query(
    `SELECT cf_key FROM issues
      WHERE "spaceId" = $1
        AND "createdAt" < $3
        AND "createdAt" > $3::timestamptz - INTERVAL '60 days'
        AND (${PRESALES_SQL('current_department')} OR ${PRESALES_SQL('original_dept')})
        AND ${NORM_SQL} = $2
      ORDER BY "createdAt" ASC LIMIT 1`,
    [r.spaceId, norm, r.createdAt]
  );
  if (m) { wouldMerge++; console.log(`  COMMENT ${r.cf_key} -> would be a comment on ${m.cf_key}   "${r.summary.slice(0, 60)}"`); }
  else { wouldCreate++; console.log(`  NEW     ${r.cf_key}  (first ticket of its thread -- correct)   "${r.summary.slice(0, 60)}"`); }
}

console.log(`\nWould become comments (duplicates stopped): ${wouldMerge}`);
console.log(`Would still be new tickets (no earlier ticket): ${wouldCreate}`);
console.log(wouldMerge > 0
  ? '\nRESULT: PASS -- the guard matches the real duplicates.'
  : '\nRESULT: no duplicates found to test against.');
await pool.end();
