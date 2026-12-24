// One live check for the three open items, each ending in PASS / FAIL:
//
//   1. VIDEO UPLOAD -- uploads a 20 MB test "video" through the same chunked
//      endpoint the editor uses (8 MB pieces, parallel after the first),
//      then reads it back with a Range request like a <video> player does.
//      The test file is deleted afterwards.
//   2. PRE-SALES EMAIL THREADING -- read-only, on REAL mail since SINCE_HOURS:
//      replies matched by the new thread index, tickets created from email,
//      and whether any of those new tickets duplicates an existing ticket's
//      subject (= a reply that still became a new ticket).
//   3. SPEED -- times the main pages' API calls.
//
// Usage: node check-live-fixes.mjs [SINCE_HOURS]   (default 24)
// Only write: the temporary upload (removed) and a 15-minute admin session
// (revoked at the end).

import pg from 'pg';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const APP_URL = `http://localhost:${process.env.PORT || 8080}`;
const SINCE_HOURS = Math.max(1, Number(process.argv[2] || 24));
const results = [];
const verdict = (name, pass, detail) => { results.push({ name, pass, detail }); };

function normalizeSubject(s) {
  return String(s || '').replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, '').replace(/\s*\[[^\]]*\]\s*$/, '').trim().toLowerCase();
}

async function session() {
  const { rows: [admin] } = await pool.query(
    `SELECT id FROM users WHERE "isActive" = true AND role ILIKE '%admin%' ORDER BY "createdAt" ASC LIMIT 1`);
  const now = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ sub: admin.id, ip: '', ua: 'live-check', iat: now, exp: now + 900 }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  await pool.query(
    `INSERT INTO user_sessions (token_hash, user_id, ip, user_agent, expires_at) VALUES ($1,$2,'','live-check',$3) ON CONFLICT (token_hash) DO NOTHING`,
    [hash, admin.id, new Date(Date.now() + 900 * 1000)]);
  return { cookie: `jira_session=${token}`, hash };
}

async function checkUpload(cookie) {
  console.log('\n=== 1. Video upload (20 MB, 8 MB pieces) ===');
  const SIZE = 20 * 1024 * 1024, CHUNK = 8 * 1024 * 1024;
  const data = crypto.randomBytes(SIZE);
  // Make it look like an mp4 to anything sniffing the first bytes.
  Buffer.from('000000206674797069736f6d', 'hex').copy(data, 0);
  const t0 = Date.now();
  let uploadId = '', done = null;
  const send = async (offset) => {
    const piece = data.subarray(offset, Math.min(offset + CHUNK, SIZE));
    const headers = { Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-Chunk-Offset': String(offset) };
    if (uploadId) headers['X-Upload-Id'] = uploadId;
    else { headers['X-File-Name'] = encodeURIComponent('live-check-video.mp4'); headers['X-File-Size'] = String(SIZE); }
    const res = await fetch(`${APP_URL}/api/uploads/chunk`, { method: 'POST', headers, body: piece });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`piece at ${offset}: HTTP ${res.status} ${body.error || ''}`);
    uploadId = body.uploadId;
    if (body.done) done = body;
  };
  try {
    await send(0);
    const rest = [];
    for (let o = CHUNK; o < SIZE; o += CHUNK) rest.push(send(o));
    await Promise.all(rest);
    const ms = Date.now() - t0;
    if (!done?.url) { verdict('Video upload', false, 'server never confirmed the whole file'); return; }
    console.log(`  uploaded in ${ms} ms -> ${done.url}`);
    const r = await fetch(APP_URL + done.url, { headers: { Range: 'bytes=0-1023' } });
    const part = Buffer.from(await r.arrayBuffer());
    const ok206 = r.status === 206, isVideo = (r.headers.get('content-type') || '').startsWith('video/mp4');
    const sameBytes = part.equals(data.subarray(0, 1024));
    const total = Number((r.headers.get('content-range') || '').split('/')[1] || 0);
    console.log(`  playback read: status ${r.status}, type ${r.headers.get('content-type')}, range ${r.headers.get('content-range')}, bytes match: ${sameBytes}`);
    const pass = ok206 && isVideo && sameBytes && total === SIZE;
    verdict('Video upload', pass, pass ? `20 MB uploaded in ${(ms / 1000).toFixed(1)}s and plays back (206, video/mp4)` : 'see lines above');
  } catch (e) {
    verdict('Video upload', false, e.message);
  } finally {
    if (uploadId && /^pg_[a-z0-9]+$/.test(uploadId)) {
      await fs.rm(path.join(process.cwd(), 'uploads', 'tmp', uploadId), { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function checkThreading() {
  console.log(`\n=== 2. Pre-Sales email threading (real mail, last ${SINCE_HOURS}h) ===`);
  const since = new Date(Date.now() - SINCE_HOURS * 3600 * 1000);
  const tbl = await pool.query(`SELECT to_regclass('public.email_thread_index') AS t`);
  if (!tbl.rows[0].t) { verdict('Pre-Sales threading', false, 'email_thread_index table missing -- no email has been processed by the new code yet'); return; }
  const { rows: idx } = await pool.query(
    `SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE thread_key LIKE 'conv:%')::int AS conv FROM email_thread_index WHERE created_at > $1`, [since]);
  console.log(`  thread index entries saved: ${idx[0].n} (with Outlook conversation id: ${idx[0].conv})`);
  const { rows: created } = await pool.query(
    `SELECT i.key, i.cf_key, i.summary, i."spaceId", i."createdAt", i.current_department
       FROM issues i
      WHERE i.emailthreadid IS NOT NULL AND i."createdAt" > $1
        AND (i.current_department ILIKE 'pre%sales%' OR i.original_dept ILIKE 'pre%sales%')
      ORDER BY i."createdAt"`, [since]);
  console.log(`  Pre-Sales tickets created from email: ${created.length}`);
  let dups = 0;
  for (const t of created) {
    const norm = normalizeSubject(t.summary);
    if (norm.length < 4) continue;
    const { rows: older } = await pool.query(
      `SELECT key, cf_key, summary FROM issues
        WHERE "spaceId" = $1 AND "createdAt" < $2 AND "createdAt" > $2::timestamptz - INTERVAL '60 days' AND key <> $3
          AND LOWER(summary) LIKE $4 LIMIT 20`,
      [t.spaceId, t.createdAt, t.key, '%' + norm.replace(/[\\%_]/g, (c) => '\\' + c) + '%']);
    const twin = older.find((o) => normalizeSubject(o.summary) === norm);
    if (twin) { dups++; console.log(`  DUPLICATE: ${t.cf_key || t.key} "${t.summary}" repeats ${twin.cf_key || twin.key}`); }
  }
  if (!created.length && !idx[0].n) {
    verdict('Pre-Sales threading', null, 'no Pre-Sales email arrived in this window -- send a test email + Reply All, then run again');
  } else {
    verdict('Pre-Sales threading', dups === 0, dups === 0
      ? `${created.length} new email ticket(s), no duplicates; ${idx[0].n} thread entries saved`
      : `${dups} reply/replies still became a new ticket`);
  }
}

async function checkSpeed(cookie) {
  console.log('\n=== 3. Speed (main pages, ms) ===');
  const { rows: [space] } = await pool.query(`SELECT key FROM spaces ORDER BY "issueCount" DESC NULLS LAST LIMIT 1`);
  const { rows: [issue] } = await pool.query(`SELECT key FROM issues ORDER BY "createdAt" DESC LIMIT 1`);
  const list = [
    ['All Tickets', `/api/issues?spaceKey=${space.key}&page=1&limit=50`],
    ['Open a ticket', `/api/issues/${issue.key}`],
    ['Spaces', '/api/spaces'],
    ['Users', '/api/users'],
    ['Custom queues', `/api/custom-queues/${space.key}`],
  ];
  let worst = 0;
  for (const [label, p] of list) {
    const t = Date.now();
    const r = await fetch(APP_URL + p, { headers: { Cookie: cookie } });
    await r.arrayBuffer();
    const ms = Date.now() - t;
    worst = Math.max(worst, ms);
    console.log(`  ${label.padEnd(16)} ${String(ms).padStart(5)} ms  (status ${r.status})`);
  }
  verdict('Server speed', worst < 1000, `slowest main call ${worst} ms`);
}

async function main() {
  if (!process.env.JWT_SECRET) { console.log('Run this inside jira_app (JWT_SECRET missing).'); return; }
  const { cookie, hash } = await session();
  try {
    await checkUpload(cookie);
    await checkThreading();
    await checkSpeed(cookie);
  } finally {
    await pool.query(`UPDATE user_sessions SET is_revoked = TRUE WHERE token_hash = $1`, [hash]).catch(() => {});
  }
  console.log('\n=== RESULT ===');
  for (const r of results) console.log(`  ${r.pass === null ? 'NO DATA' : r.pass ? 'PASS   ' : 'FAIL   '}  ${r.name}: ${r.detail}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
