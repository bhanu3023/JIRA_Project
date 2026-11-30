// Cleans up an already-saved ragged pasted-table description (the bug fixed
// in RichTextEditor.tsx's paste handler -- this is for content saved BEFORE
// that fix, which doesn't retroactively reformat on its own). Targets one
// ticket by key, passed as argv[2]. Dry-run by default (prints the parsed
// rows + what it would rewrite to); --apply to actually write.
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');
const KEY = process.argv[2];
if (!KEY) { console.log('Usage: node fix-ragged-paste-table.mjs CF-35777 [--apply]'); process.exit(1); }

const decodeEntities = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function main() {
  const { rows } = await pool.query(
    `SELECT id, key, cf_key, description FROM issues WHERE key = $1 OR cf_key = $1`,
    [KEY],
  );
  if (!rows.length) { console.log(`${KEY}: not found`); await pool.end(); return; }
  const issue = rows[0];
  const displayKey = issue.cf_key || issue.key;
  const desc = issue.description || '';

  const tableMatch = desc.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) {
    console.log(`${displayKey}: no <table> found in description -- nothing to do (description shown below for a quick look).`);
    console.log(desc.slice(0, 2000));
    await pool.end();
    return;
  }

  const tableInner = tableMatch[1];
  const rowMatches = [...tableInner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  const rawRows = rowMatches.map((m) =>
    [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => decodeEntities(c[1].replace(/<[^>]+>/g, '').trim())),
  );

  console.log(`${displayKey}: found a table with ${rawRows.length} rows, cell counts: ${rawRows.map((r) => r.length).join(', ')}`);

  // Same normalization as the paste-handler fix: trim trailing empty cells
  // per row, then either render as a plain one-line-per-item list (every row
  // reduces to exactly one cell) or pad every row to the same column count.
  const trimmedRows = rawRows.map((cells) => {
    const c = [...cells];
    while (c.length > 1 && c[c.length - 1].trim() === '') c.pop();
    return c;
  });
  const maxCols = Math.max(1, ...trimmedRows.map((r) => r.length));

  let replacement;
  if (maxCols === 1) {
    replacement = trimmedRows.map((r) => `<div>${escapeHtml(r[0] ?? '')}</div>`).join('');
    console.log(`\nWould replace the table with a plain ${trimmedRows.length}-line list:`);
  } else {
    const paddedRows = trimmedRows.map((r) => [...r, ...Array(maxCols - r.length).fill('')]);
    replacement = `<table style="border-collapse:collapse">${paddedRows.map((cells) =>
      `<tr>${cells.map((cell) => `<td style="border:1px solid #d1d5db;padding:4px 8px">${escapeHtml(cell)}</td>`).join('')}</tr>`
    ).join('')}</table>`;
    console.log(`\nWould replace the table with a clean rectangular ${trimmedRows.length}x${maxCols} table:`);
  }
  console.log(trimmedRows.map((r) => `  - ${r.join(' | ')}`).join('\n'));

  const newDescription = desc.slice(0, tableMatch.index) + replacement + desc.slice(tableMatch.index + tableMatch[0].length);

  if (!APPLY) {
    console.log('\nDry run only -- re-run with --apply to write this to the ticket.');
    await pool.end();
    return;
  }

  await pool.query(`UPDATE issues SET description = $1, "updatedAt" = NOW() WHERE id = $2`, [newDescription, issue.id]);
  console.log(`\nApplied -- ${displayKey}'s description updated.`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch {} process.exit(1); });
