// Times the API calls behind the main pages (All Tickets, open a ticket,
// spaces/users/settings lookups) end-to-end inside the app container, 3 runs
// each, so a slow backend endpoint can be told apart from slowness in the
// browser (page rendering, animations, network).
//
// Read-only: creates a short-lived session for the first active admin and
// revokes it at the end. Needs JWT_SECRET from the app container's env.
//
// Usage: node check-page-api-times.mjs

import pg from 'pg';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const JWT_SECRET = process.env.JWT_SECRET;
const APP_URL = `http://localhost:${process.env.PORT || 8080}`;

async function main() {
  if (!JWT_SECRET) { console.log('JWT_SECRET is not set in this container -- run this inside jira_app.'); return; }
  const { rows: [admin] } = await pool.query(
    `SELECT id FROM users WHERE "isActive" = true AND role ILIKE '%admin%' ORDER BY "createdAt" ASC LIMIT 1`);
  if (!admin) { console.log('No active admin user found.'); return; }
  const now = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ sub: admin.id, ip: '', ua: 'perf-check', iat: now, exp: now + 900 }, JWT_SECRET, { algorithm: 'HS256' });
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await pool.query(
    `INSERT INTO user_sessions (token_hash, user_id, ip, user_agent, expires_at) VALUES ($1,$2,'','perf-check',$3) ON CONFLICT (token_hash) DO NOTHING`,
    [tokenHash, admin.id, new Date(Date.now() + 900 * 1000)]);
  // Session JWTs are only accepted from the httpOnly login cookie (not an
  // Authorization header), so send it the way a browser does.
  const headers = { Cookie: `jira_session=${token}` };

  try {
    const { rows: [space] } = await pool.query(`SELECT key FROM spaces ORDER BY "issueCount" DESC NULLS LAST LIMIT 1`);
    const { rows: [issue] } = await pool.query(`SELECT key FROM issues ORDER BY "createdAt" DESC LIMIT 1`);
    const sk = space?.key || '';
    const endpoints = [
      ['All Tickets (page 1)', `/api/issues?spaceKey=${sk}&page=1&limit=50`],
      ['Open a ticket', `/api/issues/${issue?.key || ''}`],
      ['Ticket comments', `/api/issues/${issue?.key || ''}/comments`],
      ['Spaces list', `/api/spaces`],
      ['Space details', `/api/spaces/${sk}`],
      ['Users list', `/api/users`],
      ['Custom fields', `/api/custom-fields`],
      ['Saved filters', `/api/filters`],
      ['App settings', `/api/app-settings`],
      ['Notification prefs', `/api/notification-preferences`],
      ['Custom queues', `/api/custom-queues/${sk}`],
    ];
    console.log(`Space ${sk}, ticket ${issue?.key}. Times in ms, 3 runs each:\n`);
    for (const [label, path] of endpoints) {
      const times = [];
      let status = 0, bytes = 0;
      for (let i = 0; i < 3; i++) {
        const t0 = Date.now();
        try {
          const res = await fetch(APP_URL + path, { headers });
          const buf = await res.arrayBuffer();
          status = res.status; bytes = buf.byteLength;
        } catch (e) { status = -1; }
        times.push(Date.now() - t0);
      }
      const flag = Math.min(...times) > 1000 ? '  <-- SLOW' : Math.min(...times) > 400 ? '  <-- slowish' : '';
      console.log(`  ${label.padEnd(22)} ${times.map((t) => String(t).padStart(6)).join(' ')}   status ${status}, ${(bytes / 1024).toFixed(0)} KB${flag}`);
    }
  } finally {
    await pool.query(`UPDATE user_sessions SET is_revoked = TRUE WHERE token_hash = $1`, [tokenHash]).catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
