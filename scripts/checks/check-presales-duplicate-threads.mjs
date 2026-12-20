// Read-only: find real evidence of the reported bug -- a reply to an
// existing Pre-Sales-Team ticket's email thread creating a NEW ticket
// instead of being added as a comment on the original. Groups recent
// Pre-Sales-Team tickets by normalized subject (stripping Re:/Fwd: prefixes
// and bracketed ticket-key suffixes) + reporter email; a group with more
// than one ticket is a likely duplicate-from-same-thread case.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

function normalizeSubject(s) {
  return String(s || '')
    .replace(/^(re|fwd?):\s*/i, '')
    .replace(/^(re|fwd?):\s*/i, '') // double prefix, e.g. "Re: Fwd:"
    .replace(/\s*\[[^\]]*\]\s*$/, '')
    .trim()
    .toLowerCase();
}

async function main() {
  const { rows } = await pool.query(
    `SELECT i.key, i.cf_key, i.summary, i."createdAt", i."emailthreadid", r.email AS reporter_email
     FROM issues i LEFT JOIN users r ON r.id = i."reporterId"
     WHERE lower(i.current_department) = 'pre-sales-team' AND i."createdAt" > NOW() - INTERVAL '60 days'
     ORDER BY i."createdAt" ASC`,
  );

  const groups = new Map();
  for (const r of rows) {
    const norm = normalizeSubject(r.summary);
    const key = `${(r.reporter_email || '').toLowerCase()}|||${norm}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  let dupGroups = 0;
  for (const [key, tickets] of groups) {
    if (tickets.length < 2) continue;
    dupGroups++;
    const [reporterEmail, norm] = key.split('|||');
    console.log(`\n=== Possible duplicate thread: "${norm}" from ${reporterEmail || '(no reporter)'} ===`);
    for (const t of tickets) {
      console.log(`  ${t.cf_key || t.key}  created ${t.createdAt.toISOString()}  emailthreadid=${t.emailthreadid || 'NULL'}  summary="${t.summary}"`);
    }
  }
  console.log(`\n${dupGroups} possible duplicate-thread group(s) found out of ${groups.size} distinct (reporter, subject) groups, ${rows.length} tickets scanned (last 60 days).`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
