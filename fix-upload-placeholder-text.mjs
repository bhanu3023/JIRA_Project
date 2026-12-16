// Repair: ticket descriptions and comments that were saved with an upload
// chip still in them -- e.g. CF-36157: 'Uploading "Inprogress workspaces.xlsx"…'.
// New saves can no longer do this (sanitizeRichText strips the chip on the
// server); this cleans the ones already stored.
//
// Handles the chip as a <span> and as bare text (the sanitizer may have
// dropped the span), with " or &quot; quotes and an optional "45%".
//  - If the real file/image link sits right after the chip, the chip is just
//    removed (the upload did finish).
//  - Otherwise it becomes a short red note naming the file, so nobody is left
//    looking at a frozen "Uploading…".
//
// Dry run by default: lists what would change. Add --apply to write.
//   docker cp fix-upload-placeholder-text.mjs jira_app:/app/ && docker exec jira_app node fix-upload-placeholder-text.mjs
import pg from 'pg';

const APPLY = process.argv.includes('--apply');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const Q = '(?:&quot;|"|&#34;)';
const TAIL = '(?:\\s*\\d{1,3}%)?\\s*(?:…|&hellip;|&#8230;|\\.\\.\\.)?';
const LABEL = `Uploading\\s+(?:${Q}([^<"]{1,200}?)${Q}|(pasted image))${TAIL}`;
const SPAN_RE = new RegExp(`<span\\b[^>]*>\\s*${LABEL}\\s*</span>(?:&nbsp;|\\u00a0)?`, 'gi');
const BARE_RE = new RegExp(`${LABEL}(?:&nbsp;|\\u00a0)?`, 'gi');

const note = (name) =>
  `<span style="display:inline-block;padding:4px 8px;background:#fef2f2;border-radius:6px;color:#b91c1c;font-size:12px;">[Upload did not complete${name ? `: ${name}` : ''} — please attach it again]</span>`;

function repair(html) {
  if (!html) return null;
  let removed = 0, noted = 0;
  const fix = (match, fileName, pasted, offset, full) => {
    const after = full.slice(offset + match.length, offset + match.length + 300);
    if (/^\s*(?:&nbsp;)?\s*<(?:img|a\b|span[^>]*data-rte-img-wrap)/i.test(after)) { removed++; return ''; }
    noted++;
    return note(fileName ? fileName.trim() : pasted ? 'pasted image' : '');
  };
  let next = html.replace(SPAN_RE, fix);
  next = next.replace(BARE_RE, (m, f, p, off, full) => {
    // skip text that is already inside one of our notes
    if (/Upload did not complete/.test(full.slice(Math.max(0, off - 60), off))) return m;
    return fix(m, f, p, off, full);
  });
  return next === html ? null : { next, removed, noted };
}

async function main() {
  console.log(APPLY ? 'APPLY mode: writing changes.\n' : 'DRY RUN: nothing is written. Add --apply to fix.\n');
  let total = 0;

  const issues = await pool.query(
    `SELECT id, key, cf_key, description FROM issues WHERE description ILIKE '%Uploading %'`,
  );
  for (const r of issues.rows) {
    const res = repair(r.description);
    if (!res) continue;
    total++;
    console.log(`Description ${r.cf_key || r.key}: ${res.removed} leftover chip(s) removed, ${res.noted} replaced with a note`);
    if (APPLY) await pool.query(`UPDATE issues SET description = $1 WHERE id = $2`, [res.next, r.id]);
  }

  const comments = await pool.query(
    `SELECT c.id, i.key, i.cf_key, c.body FROM comments c JOIN issues i ON i.id = c."issueId" WHERE c.body ILIKE '%Uploading %'`,
  );
  for (const r of comments.rows) {
    const res = repair(r.body);
    if (!res) continue;
    total++;
    console.log(`Comment ${r.id} on ${r.cf_key || r.key}: ${res.removed} leftover chip(s) removed, ${res.noted} replaced with a note`);
    if (APPLY) await pool.query(`UPDATE comments SET body = $1 WHERE id = $2`, [res.next, r.id]);
  }

  console.log(`\n${total} item(s) ${APPLY ? 'fixed' : 'would be fixed'}.`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
