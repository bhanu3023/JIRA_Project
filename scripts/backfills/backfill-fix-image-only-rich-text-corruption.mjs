// sanitizeRichText's safety net (jira-pg-api.ts) used to treat ANY save that
// stripped down to zero visible TEXT as a destructive sanitize failure and
// fall back to escaping the entire original HTML as literal text -- but a
// description/comment/root-cause that's PURELY an uploaded image (or just a
// divider) legitimately has zero text even when sanitizing worked
// perfectly. Every row saved that way got its real `<img src="...">` (or
// `<hr>`) permanently mangled into visible `&lt;img src="..."&gt;` text
// (confirmed for real on CF-36242). The safety net itself is now fixed to
// stop doing this going forward (see hasVisualContent in sanitizeRichText);
// this is the one-time cleanup for rows already corrupted before that fix
// shipped.
//
// The corruption is always a whole-string escape of exactly `<` -> `&lt;`
// and `>` -> `&gt;` (see the old fallback: html.replace(/</g,
// '&lt;').replace(/>/g, '&gt;')), and only ever fires when the saved content
// had zero real text anywhere -- so reversing those two entities across the
// WHOLE value, for rows matching this exact signature, exactly restores the
// original already-sanitized HTML byte for byte. Re-run through the current
// sanitizer afterward as a defense-in-depth pass, same as a fresh save would
// get today.
//
// Dry-run by default; pass --apply to write. Never prints full HTML bodies
// (could contain customer data) -- only counts and the ticket key per row.
//
// Usage: node backfill-fix-image-only-rich-text-corruption.mjs [--apply]
import pg from 'pg';
import sanitizeHtml from 'sanitize-html';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');

// Kept in sync with RICH_TEXT_SANITIZE_OPTIONS in src/lib/jira-pg-api.ts.
const OPTIONS = {
  allowedTags: [
    'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'blockquote',
    'ul', 'ol', 'li', 'a', 'img', 'code', 'pre', 'span', 'div',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr',
    'details', 'summary', 'sub', 'sup', 'mark',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel', 'class', 'title', 'style', 'data-*'],
    img: ['src', 'alt', 'width', 'height', 'style', 'title', 'loading', 'data-*'],
    span: ['class', 'style', 'title', 'contenteditable', 'data-*'],
    div: ['class', 'style', 'contenteditable', 'data-*'],
    p: ['class', 'style', 'data-*'],
    blockquote: ['class', 'style', 'data-*'],
    ul: ['class', 'style', 'data-*'],
    ol: ['class', 'style', 'data-*'],
    li: ['class', 'style', 'data-*'],
    table: ['class', 'style', 'data-*'],
    thead: ['class', 'style', 'data-*'],
    tbody: ['class', 'style', 'data-*'],
    tr: ['class', 'style', 'data-*'],
    td: ['colspan', 'rowspan', 'class', 'style', 'data-*'],
    th: ['colspan', 'rowspan', 'class', 'style', 'data-*'],
    '*': ['class', 'data-*'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowVulnerableTags: false,
};

const CORRUPTION_SIGNATURE = /&lt;(img|hr)\b/i;

function repair(val) {
  if (!val || !CORRUPTION_SIGNATURE.test(val)) return null;
  const decoded = val.replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return sanitizeHtml(decoded, OPTIONS);
}

async function run() {
  let affectedTotal = 0;

  {
    const { rows } = await pool.query(
      `SELECT c.id AS id, i.key AS key, c.body AS val FROM comments c JOIN issues i ON i.id = c."issueId" WHERE c.body IS NOT NULL AND c.body != ''`
    );
    let affected = 0;
    for (const r of rows) {
      const repaired = repair(r.val);
      if (repaired === null || repaired === r.val) continue;
      affected++;
      console.log(`comments.body on ${r.key}: corrupted image/hr-only content found${APPLY ? ' -- repairing' : ''}`);
      if (APPLY) await pool.query(`UPDATE comments SET body = $1 WHERE id = $2`, [repaired, r.id]);
    }
    console.log(`comments.body: ${rows.length} rows checked, ${affected} corrupted${APPLY ? ' (repaired)' : ' (dry run)'}\n`);
    affectedTotal += affected;
  }

  for (const col of ['description', '"rootCause"', '"fixDescription"']) {
    const plainCol = col.replace(/"/g, '');
    const { rows } = await pool.query(
      `SELECT id, key, ${col} AS val FROM issues WHERE ${col} IS NOT NULL AND ${col} != ''`
    );
    let affected = 0;
    for (const r of rows) {
      const repaired = repair(r.val);
      if (repaired === null || repaired === r.val) continue;
      affected++;
      console.log(`issues.${plainCol} on ${r.key}: corrupted image/hr-only content found${APPLY ? ' -- repairing' : ''}`);
      if (APPLY) await pool.query(`UPDATE issues SET ${col} = $1 WHERE id = $2`, [repaired, r.id]);
    }
    console.log(`issues.${plainCol}: ${rows.length} rows checked, ${affected} corrupted${APPLY ? ' (repaired)' : ' (dry run)'}\n`);
    affectedTotal += affected;
  }

  console.log(affectedTotal === 0 ? 'No corrupted rows found.' : `${affectedTotal} row(s) ${APPLY ? 'repaired' : 'would be repaired'}.`);
  if (!APPLY) console.log('Dry run only. Re-run with --apply to write the repaired versions.');
  await pool.end();
}

run().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
