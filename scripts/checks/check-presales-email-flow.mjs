// End-to-end test of the Pre-Sales email flow, through the app's REAL email
// intake (/api/email/receive) -- the same endpoint the mailbox pollers post
// to. Ends in PASS / FAIL:
//
//   1. a first email to the team list  -> must CREATE a ticket in the
//      Pre-Sales-Team queue
//   2. a reply on the same thread       -> must become a COMMENT on that
//      ticket, not a second ticket
//
// The test ticket (and its comments) is deleted at the end. Side effects
// while it exists: the normal "new Pre-Sales ticket" notification may go
// out once (subject starts with "[TEST - please ignore]").
//
// Usage: node check-presales-email-flow.mjs <team-list-address>

import pg from 'pg';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

const LIST = String(process.argv[2] || '').trim().toLowerCase();
if (!LIST.includes('@')) { console.log('Usage: node check-presales-email-flow.mjs <team-list-address>'); process.exit(1); }

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const APP_URL = `http://localhost:${process.env.PORT || 8080}`;
const fail = async (msg) => { console.log(`\nRESULT: FAIL -- ${msg}`); await cleanup(); process.exit(1); };

let sessionHash = null;
let testKey = null;
const msgIds = [];

async function cleanup() {
  try {
    if (testKey) {
      await pool.query(`DELETE FROM email_thread_index WHERE issue_key = $1`, [testKey]).catch(() => {});
      await pool.query(`DELETE FROM issues WHERE key = $1`, [testKey]).catch(() => {});
      console.log(`(test ticket ${testKey} deleted)`);
    }
    if (msgIds.length) await pool.query(`DELETE FROM processed_emails WHERE message_id = ANY($1::text[])`, [msgIds]).catch(() => {});
    if (sessionHash) await pool.query(`UPDATE user_sessions SET is_revoked = TRUE WHERE token_hash = $1`, [sessionHash]).catch(() => {});
  } finally {
    await pool.end().catch(() => {});
  }
}

// 0. Mapping in place?
const alias = await pool.query(`SELECT space_key, department FROM email_aliases WHERE LOWER(address) = $1`, [LIST]).catch(() => ({ rows: [] }));
if (!alias.rows[0]) await fail(`${LIST} is not linked to a queue (no email_aliases row). Run the INSERT command first.`);
console.log(`Mapping: ${LIST} -> space ${alias.rows[0].space_key}, queue ${alias.rows[0].department}`);

// Admin session (15 min, revoked at the end) -- the intake accepts posts
// from logged-in email managers as well as from the pollers.
const { rows: [admin] } = await pool.query(`SELECT id FROM users WHERE "isActive" = true AND role ILIKE '%admin%' ORDER BY "createdAt" ASC LIMIT 1`);
const now = Math.floor(Date.now() / 1000);
const token = jwt.sign({ sub: admin.id, ip: '', ua: 'presales-check', iat: now, exp: now + 900 }, process.env.JWT_SECRET, { algorithm: 'HS256' });
sessionHash = crypto.createHash('sha256').update(token).digest('hex');
await pool.query(
  `INSERT INTO user_sessions (token_hash, user_id, ip, user_agent, expires_at) VALUES ($1,$2,'','presales-check',$3) ON CONFLICT (token_hash) DO NOTHING`,
  [sessionHash, admin.id, new Date(Date.now() + 900 * 1000)]);
const cookie = `jira_session=${token}`;

const stamp = Date.now().toString(36);
const subject = `[TEST - please ignore] Presales flow check ${stamp}`;
const convId = `presales-check-conv-${stamp}`;
const sender = `presales.flow.check.${stamp}@example.com`;
const post = async (payload) => {
  const r = await fetch(`${APP_URL}/api/email/receive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

// 1. First email -> new ticket
const firstId = `<presales-check-1-${stamp}@example.com>`;
msgIds.push(firstId);
const r1 = await post({ from: `Flow Check <${sender}>`, to: LIST, cc: '', subject, body: '<p>First email of the thread.</p>', messageId: firstId, conversationId: convId });
console.log(`\n1. First email -> HTTP ${r1.status} ${JSON.stringify(r1.body).slice(0, 160)}`);
const t1 = await pool.query(
  `SELECT key, cf_key, current_department, (SELECT key FROM spaces s WHERE s.id = i."spaceId") AS space FROM issues i WHERE summary = $1`, [subject]);
if (t1.rows.length !== 1) await fail(`expected 1 ticket after the first email, found ${t1.rows.length}`);
testKey = t1.rows[0].key;
console.log(`   Ticket ${t1.rows[0].cf_key || testKey} created in space ${t1.rows[0].space}, queue ${t1.rows[0].current_department}`);
if (!/pre.?sales/i.test(t1.rows[0].current_department || '')) await fail(`ticket landed in queue "${t1.rows[0].current_department}", not Pre-Sales-Team`);

// 2. Reply from someone else on the same thread -> comment
const replyId = `<presales-check-2-${stamp}@example.com>`;
msgIds.push(replyId);
const r2 = await post({ from: `Other Person <other.${sender}>`, to: LIST, cc: '', subject: `RE: ${subject}`, body: '<p>This is the reply.</p>', messageId: replyId, inReplyTo: firstId, references: firstId, conversationId: convId });
console.log(`\n2. Reply -> HTTP ${r2.status} ${JSON.stringify(r2.body).slice(0, 160)}`);
const t2 = await pool.query(`SELECT key FROM issues WHERE summary IN ($1, $2)`, [subject, `RE: ${subject}`]);
const comments = await pool.query(
  `SELECT left(regexp_replace(c.body, '<[^>]+>', ' ', 'g'), 60) AS text FROM comments c JOIN issues i ON i.id = c."issueId" WHERE i.key = $1`, [testKey]);
console.log(`   Tickets for this thread: ${t2.rows.length}   Comments on ${testKey}: ${comments.rows.length}`);
if (t2.rows.length !== 1) {
  for (const r of t2.rows) if (r.key !== testKey) await pool.query(`DELETE FROM issues WHERE key = $1`, [r.key]).catch(() => {});
  await fail('the reply created a second ticket instead of a comment');
}
if (!comments.rows.some((c) => /this is the reply/i.test(c.text))) await fail('the reply did not appear as a comment on the ticket');

// 3. Reply with NO thread headers (Graph often drops them) -> still a comment
const reply2Id = `<presales-check-3-${stamp}@example.com>`;
msgIds.push(reply2Id);
const r3 = await post({ from: `Third Person <third.${sender}>`, to: `someone@example.com`, cc: LIST, subject: `Re: ${subject}`, body: '<p>Reply without thread headers.</p>', messageId: reply2Id });
console.log(`\n3. Reply with no thread headers, list only in Cc -> HTTP ${r3.status} ${JSON.stringify(r3.body).slice(0, 160)}`);
const t3 = await pool.query(`SELECT key FROM issues WHERE summary IN ($1, $2, $3)`, [subject, `RE: ${subject}`, `Re: ${subject}`]);
const comments3 = await pool.query(`SELECT count(*)::int AS n FROM comments c JOIN issues i ON i.id = c."issueId" WHERE i.key = $1`, [testKey]);
console.log(`   Tickets for this thread: ${t3.rows.length}   Comments on ${testKey}: ${comments3.rows[0].n}`);
if (t3.rows.length !== 1) {
  for (const r of t3.rows) if (r.key !== testKey) await pool.query(`DELETE FROM issues WHERE key = $1`, [r.key]).catch(() => {});
  await fail('a reply without thread headers created a second ticket');
}

console.log('\nRESULT: PASS -- first email created the Pre-Sales ticket, both replies became comments, no duplicate ticket.');
await cleanup();
