// Read-only: asks Jira directly what happened in the PSM (Pre-Sales) project
// over the last HOURS hours -- every ticket Jira created, its comment count,
// and whether this app has it (as its own ticket, or merged as a comment).
// Uses the app's own Jira login from app_settings. Nothing is written.
//
// Usage: node check-psm-jira-recent.mjs [HOURS]   (default 6)

import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const HOURS = Math.max(1, Number(process.argv[2] || 6));

const { rows } = await pool.query(`SELECT key, value FROM app_settings WHERE key IN ('jira_url','jira_email','jira_token')`);
const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
if (!s.jira_token || !s.jira_email || !s.jira_url) {
  console.log('Jira login not found in app_settings -- cannot check.');
  process.exit(1);
}
const auth = 'Basic ' + Buffer.from(`${s.jira_email}:${s.jira_token}`).toString('base64');

const jql = encodeURIComponent(`project = PSM AND (created >= "-${HOURS * 60}m" OR updated >= "-${HOURS * 60}m") ORDER BY key ASC`);
const res = await fetch(`${s.jira_url}/rest/api/3/search/jql?jql=${jql}&maxResults=50&fields=summary,created,updated,comment`, {
  headers: { Authorization: auth, Accept: 'application/json' },
});
if (!res.ok) { console.log(`Jira search failed: HTTP ${res.status}`); process.exit(1); }
const data = await res.json();
const issues = data.issues || [];

let merged = [];
try { merged = (await pool.query(`SELECT jira_key, merged_into_key FROM jira_merged_duplicates`)).rows; } catch { /* table not created yet */ }
const mergedMap = Object.fromEntries(merged.map((m) => [m.jira_key, m.merged_into_key]));

const { rows: ckRows } = await pool.query(`SELECT value FROM app_settings WHERE key = 'jira_sync_last_num_PSM'`).catch(() => ({ rows: [] }));
console.log(`PSM tickets created/updated in Jira in the last ${HOURS}h: ${issues.length}`);
if (ckRows[0]) console.log(`App's PSM new-ticket checkpoint: PSM-${ckRows[0].value}`);
console.log('');
for (const ji of issues) {
  const f = ji.fields || {};
  const { rows: [local] } = await pool.query(
    `SELECT cf_key, (SELECT count(*) FROM comments c WHERE c."issueId" = i.id)::int AS comments FROM issues i WHERE key = $1`, [ji.key]);
  const inApp = local
    ? `in app as ${local.cf_key} (${local.comments} comments)`
    : mergedMap[ji.key] ? `merged into ${mergedMap[ji.key]} as a comment` : 'NOT in app';
  console.log(`${ji.key}  created ${f.created}  Jira comments: ${f.comment?.total ?? 0}  -> ${inApp}`);
  console.log(`         "${String(f.summary || '').slice(0, 70)}"`);
}
await pool.end();
