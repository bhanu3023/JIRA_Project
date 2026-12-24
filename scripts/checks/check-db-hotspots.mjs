// What is making the app slow RIGHT NOW, measured over a live window of
// normal use (default 300s):
//   1. per-table full-scan (seq scan) activity during the window only
//      (pg_stat counters are lifetime totals, so the window diff matters)
//   2. slow queries actually running: pg_stat_activity is sampled every
//      second and any query active for > 300ms is recorded, grouped by text
//   3. existing indexes on the hottest tables
//
// Read-only.  Usage: node check-db-hotspots.mjs [SECONDS]
// Keep using the app normally while it runs (click around tickets/filters).

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const SECONDS = Math.max(30, Number(process.argv[2] || 300));

async function snap() {
  const { rows } = await pool.query(
    `SELECT relname, n_live_tup::bigint AS rows, seq_scan::bigint, seq_tup_read::bigint, COALESCE(idx_scan,0)::bigint AS idx_scan
       FROM pg_stat_user_tables`);
  return Object.fromEntries(rows.map((r) => [r.relname, r]));
}

function norm(q) {
  return String(q || '')
    .replace(/\s+/g, ' ')
    .replace(/'[^']*'/g, "'?'")
    .replace(/\b\d+\b/g, '?')
    .slice(0, 220);
}

async function main() {
  console.log(`Watching the database for ${SECONDS}s -- keep using the app normally...\n`);
  const before = await snap();
  const slow = new Map(); // text -> { hits, maxMs }
  const myPid = (await pool.query('SELECT pg_backend_pid() AS p')).rows[0].p;
  const end = Date.now() + SECONDS * 1000;
  while (Date.now() < end) {
    try {
      const { rows } = await pool.query(
        `SELECT pid, EXTRACT(EPOCH FROM (now() - query_start)) * 1000 AS ms, query
           FROM pg_stat_activity
          WHERE state = 'active' AND datname = current_database() AND pid <> $1
            AND query_start < now() - interval '300 milliseconds'`, [myPid]);
      for (const r of rows) {
        const k = norm(r.query);
        const e = slow.get(k) || { hits: 0, maxMs: 0 };
        e.hits += 1;
        e.maxMs = Math.max(e.maxMs, Math.round(Number(r.ms)));
        slow.set(k, e);
      }
    } catch { /* keep sampling */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const after = await snap();

  console.log('=== 1. Full-table scans during the window (top 12 by rows read) ===');
  const diffs = Object.values(after).map((a) => {
    const b = before[a.relname] || { seq_scan: 0, seq_tup_read: 0, idx_scan: 0 };
    return {
      table: a.relname,
      rows: Number(a.rows),
      seqScans: Number(a.seq_scan) - Number(b.seq_scan),
      rowsRead: Number(a.seq_tup_read) - Number(b.seq_tup_read),
      idxScans: Number(a.idx_scan) - Number(b.idx_scan),
    };
  }).filter((d) => d.seqScans > 0).sort((x, y) => y.rowsRead - x.rowsRead).slice(0, 12);
  if (!diffs.length) console.log('  (no full-table scans in the window)');
  for (const d of diffs) {
    console.log(`  ${d.table.padEnd(28)} rows=${String(d.rows).padStart(8)}  fullScans=${String(d.seqScans).padStart(6)}  rowsRead=${String(d.rowsRead).padStart(12)}  indexScans=${d.idxScans}`);
  }

  console.log('\n=== 2. Slow queries seen running (>300ms), most frequent first ===');
  const list = [...slow.entries()].sort((a, b) => b[1].hits - a[1].hits).slice(0, 15);
  if (!list.length) console.log('  (none -- no query ran longer than 300ms while sampling)');
  for (const [q, e] of list) console.log(`  seen ${String(e.hits).padStart(3)}x  max ${String(e.maxMs).padStart(6)}ms  ${q}`);

  const hot = diffs.slice(0, 5).map((d) => d.table);
  for (const t of ['issues', 'user_worked_on_tickets', 'issue_history']) if (!hot.includes(t)) hot.push(t);
  console.log('\n=== 3. Existing indexes on the hottest tables ===');
  const { rows: idx } = await pool.query(
    `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY tablename, indexname`, [hot]);
  let cur = '';
  for (const r of idx) {
    if (r.tablename !== cur) { cur = r.tablename; console.log(`  [${cur}]`); }
    console.log(`    ${r.indexdef.replace(/^CREATE (UNIQUE )?INDEX \S+ ON public\.\S+ USING /, (m, u) => (u ? 'UNIQUE ' : ''))}`);
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
