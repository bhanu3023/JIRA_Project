// Read-only: asks Microsoft 365 (with the app's own tenant-wide access) what
// an address really is -- a mailbox the app can read, a Microsoft 365 group,
// or a plain distribution list -- who is on it, and which of those members
// this app already reads. Nothing is written anywhere.
//
// Usage: node check-mailbox-type.mjs <address>

import pg from 'pg';

const addr = String(process.argv[2] || '').trim().toLowerCase();
if (!addr.includes('@')) { console.log('Usage: node check-mailbox-type.mjs <address>'); process.exit(1); }

const { MICROSOFT_CLIENT_ID: cid, MICROSOFT_CLIENT_SECRET: secret, MICROSOFT_TENANT_ID: tenant } = process.env;
if (!cid || !secret || !tenant) { console.log('Microsoft app credentials missing in the app environment.'); process.exit(1); }

const tokRes = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cid, client_secret: secret, scope: 'https://graph.microsoft.com/.default' }),
});
if (!tokRes.ok) { console.log(`Token request failed: HTTP ${tokRes.status}`); process.exit(1); }
const token = (await tokRes.json()).access_token;
const g = async (path) => {
  const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ConsistencyLevel: 'eventual' } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const enc = encodeURIComponent(addr);

console.log(`Checking: ${addr}\n`);

// 1. A mailbox (user or shared mailbox)?
const u = await g(`/users/${enc}?$select=displayName,mail,userPrincipalName,accountEnabled`);
if (u.status === 200) {
  console.log(`MAILBOX: yes -- "${u.body.displayName}" (account enabled: ${u.body.accountEnabled})`);
  const inbox = await g(`/users/${enc}/mailFolders/Inbox/messages?$top=5&$orderby=receivedDateTime desc&$select=subject,receivedDateTime`);
  if (inbox.status === 200) {
    console.log(`  App can read its Inbox: YES. Latest messages:`);
    for (const m of inbox.body.value || []) console.log(`    ${m.receivedDateTime}  ${String(m.subject || '').slice(0, 70)}`);
    if (!(inbox.body.value || []).length) console.log('    (Inbox is empty)');
  } else {
    console.log(`  App can read its Inbox: NO (HTTP ${inbox.status}: ${inbox.body?.error?.code || ''})`);
  }
} else {
  console.log(`MAILBOX details: not visible (HTTP ${u.status}) -- trying to read its mail directly...`);
  // The app may be allowed to read mail (Mail.Read) without being allowed to
  // look up users/groups (User.Read.All / Group.Read.All). Reading works for
  // a real or shared mailbox; a distribution list has no mailbox -> 404.
  const inbox = await g(`/users/${enc}/mailFolders/Inbox/messages?$top=10&$orderby=receivedDateTime desc&$select=subject,receivedDateTime`);
  if (inbox.status === 200) {
    console.log(`  App can read its Inbox: YES -- it is a mailbox (shared or user). Latest messages:`);
    for (const m of inbox.body.value || []) console.log(`    ${m.receivedDateTime}  ${String(m.subject || '').slice(0, 70)}`);
    if (!(inbox.body.value || []).length) console.log('    (Inbox is empty)');
  } else {
    console.log(`  App can read its Inbox: NO (HTTP ${inbox.status}: ${inbox.body?.error?.code || ''})`);
    if (inbox.status === 404) console.log('  -> No mailbox at this address: it is most likely a distribution list.');
  }
}

// 2. A group / distribution list?
const grp = await g(`/groups?$filter=mail eq '${addr.replace(/'/g, "''")}' or proxyAddresses/any(p:p eq 'smtp:${addr.replace(/'/g, "''")}')&$select=id,displayName,groupTypes,mailEnabled,securityEnabled&$count=true`);
const groups = grp.body.value || [];
if (grp.status !== 200) console.log(`\nGROUP lookup failed: HTTP ${grp.status} ${grp.body?.error?.code || ''}`);
for (const gr of groups) {
  const unified = (gr.groupTypes || []).includes('Unified');
  console.log(`\nGROUP: "${gr.displayName}" -- ${unified ? 'Microsoft 365 group (has its own mailbox)' : 'distribution list (no mailbox of its own)'}`);
  const mem = await g(`/groups/${gr.id}/members?$top=200&$select=displayName,mail,userPrincipalName`);
  const members = (mem.body.value || []).map((m) => String(m.mail || m.userPrincipalName || '').toLowerCase()).filter(Boolean);
  console.log(`  Members (${members.length}): ${members.join(', ') || '(could not list)'}`);
  try {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    const { rows } = await pool.query(`SELECT LOWER(address) AS a FROM email_configs`);
    await pool.end();
    const polled = new Set(rows.map((r) => r.a));
    const read = members.filter((m) => polled.has(m));
    console.log(`  Members this app already reads: ${read.join(', ') || 'NONE'}`);
  } catch { /* db optional */ }
  if (unified) {
    const th = await g(`/groups/${gr.id}/threads?$top=5`);
    console.log(`  App can read the group's conversations: ${th.status === 200 ? 'YES' : `NO (HTTP ${th.status})`}`);
  }
}
if (grp.status === 200 && !groups.length) console.log('\nGROUP: no group with this address.');
