// Read-only: finds which mailboxes this app already reads actually receive
// mail sent to a distribution list (a DL has no mailbox of its own -- its
// mail is copied into each member's mailbox). Searches ALL folders of every
// mailbox in email_configs for the last DAYS days, because Outlook rules
// often move DL mail out of the Inbox. Nothing is written anywhere.
//
// Usage: node find-dl-recipients.mjs <dl-address> [DAYS]   (default 7)

import pg from 'pg';

const dl = String(process.argv[2] || '').trim().toLowerCase();
const DAYS = Math.max(1, Number(process.argv[3] || 7));
if (!dl.includes('@')) { console.log('Usage: node find-dl-recipients.mjs <dl-address> [DAYS]'); process.exit(1); }
const dlLocal = dl.split('@')[0];

const { MICROSOFT_CLIENT_ID: cid, MICROSOFT_CLIENT_SECRET: secret, MICROSOFT_TENANT_ID: tenant } = process.env;
const tokRes = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cid, client_secret: secret, scope: 'https://graph.microsoft.com/.default' }),
});
if (!tokRes.ok) { console.log(`Token request failed: HTTP ${tokRes.status}`); process.exit(1); }
const token = (await tokRes.json()).access_token;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const { rows } = await pool.query(`SELECT DISTINCT LOWER(address) AS a FROM email_configs ORDER BY 1`);
await pool.end();

const since = Date.now() - DAYS * 86400000;
const folderNames = new Map();
async function folderName(mbx, id) {
  const k = `${mbx}|${id}`;
  if (folderNames.has(k)) return folderNames.get(k);
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mbx)}/mailFolders/${id}?$select=displayName`, { headers: { Authorization: `Bearer ${token}` } });
  const n = r.ok ? (await r.json()).displayName : '?';
  folderNames.set(k, n);
  return n;
}

console.log(`Searching ${rows.length} mailboxes for mail to ${dl} in the last ${DAYS} days...\n`);
const hits = [];
for (const { a: mbx } of rows) {
  const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mbx)}/messages?$search=${encodeURIComponent(`"${dlLocal}"`)}&$top=25&$select=subject,receivedDateTime,toRecipients,ccRecipients,parentFolderId`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  if (!r.ok) continue;
  const msgs = ((await r.json()).value || []).filter((m) => {
    const rcpt = [...(m.toRecipients || []), ...(m.ccRecipients || [])].map((x) => String(x.emailAddress?.address || '').toLowerCase());
    return rcpt.includes(dl) && new Date(m.receivedDateTime).getTime() >= since;
  });
  if (!msgs.length) continue;
  const folders = {};
  for (const m of msgs) { const f = await folderName(mbx, m.parentFolderId); folders[f] = (folders[f] || 0) + 1; }
  hits.push({ mbx, count: msgs.length, folders, latest: msgs.map((m) => m.receivedDateTime).sort().pop(), sample: msgs[0].subject });
}

hits.sort((x, y) => y.count - x.count);
if (!hits.length) console.log('No mailbox the app reads has received mail to this list in that period.');
for (const h of hits) {
  console.log(`${h.mbx}: ${h.count} message(s), latest ${h.latest}`);
  console.log(`    folders: ${Object.entries(h.folders).map(([f, n]) => `${f} (${n})`).join(', ')}`);
  console.log(`    e.g. "${String(h.sample || '').slice(0, 70)}"`);
}
