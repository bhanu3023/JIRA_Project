// Live activity for admins (Settings > User Management > Live activity).
//
// Two sources feed it:
//  1. Presence heartbeats from the browser (PresenceTracker): which page each
//     signed-in person has open right now, sent on every page change and
//     every 30s while the tab is open. A person counts as online while their
//     last heartbeat is under 90s old; "away" while the tab is in the
//     background.
//  2. Successful write requests (create / update / comment / log work ...),
//     recorded by the API handler after the response succeeds, so failed or
//     rejected requests never show as something someone did.
//
// History is kept for 30 days and pruned automatically.
import { pgPool as pool } from '@/lib/pg-pool';

let _ready: Promise<void> | null = null;
function ensureTables(): Promise<void> {
  if (!_ready) {
    _ready = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS user_presence (
        user_id    TEXT PRIMARY KEY,
        path       TEXT,
        section    TEXT,
        issue_key  TEXT,
        page_title TEXT,
        visible    BOOLEAN NOT NULL DEFAULT TRUE,
        since      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      await pool.query(`CREATE TABLE IF NOT EXISTS user_activity_log (
        id        BIGSERIAL PRIMARY KEY,
        user_id   TEXT NOT NULL,
        at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        kind      TEXT NOT NULL,
        section   TEXT,
        issue_key TEXT,
        detail    TEXT
      )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS user_activity_log_at_idx ON user_activity_log (at DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS user_activity_log_user_idx ON user_activity_log (user_id, at DESC)`);
    })().catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

let _lastPrune = 0;
function pruneOccasionally() {
  const now = Date.now();
  if (now - _lastPrune < 60 * 60 * 1000) return;
  _lastPrune = now;
  pool.query(`DELETE FROM user_activity_log WHERE at < NOW() - INTERVAL '30 days'`).catch(() => {});
}

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/i;

/** Human name for the part of the app a URL path belongs to. */
export function describePath(rawPath: string): { section: string; issueKey: string | null } {
  const path = (rawPath || '/').split('?')[0].split('#')[0];
  const issue = path.match(/^\/issues\/([^/]+)/);
  if (issue) {
    const ref = decodeURIComponent(issue[1]);
    return { section: 'Ticket', issueKey: ISSUE_KEY_RE.test(ref) ? ref.toUpperCase() : ref };
  }
  const space = path.match(/^\/spaces\/([^/]+)/);
  if (space) return { section: `Space ${decodeURIComponent(space[1]).toUpperCase()}`, issueKey: null };
  const map: [string, string][] = [
    ['/dashboard', 'Home'], ['/filters', 'Filters'], ['/my-dashboard', 'Dashboard'],
    ['/reports', 'Reports'], ['/kb', 'KB Articles'], ['/worklog', 'Worklog'],
    ['/test-repository', 'Test Repository'], ['/mbr', 'MBR'], ['/settings', 'Settings'],
    ['/spaces', 'Spaces'], ['/profile', 'Profile'], ['/notifications', 'Notifications'],
  ];
  for (const [prefix, name] of map) {
    if (path === prefix || path.startsWith(prefix + '/')) return { section: name, issueKey: null };
  }
  return { section: path === '/' ? 'Home' : path, issueKey: null };
}

/** Browser heartbeat: what page this person has open. */
export async function recordPresence(userId: string, body: { path?: string; title?: string; visible?: boolean }) {
  await ensureTables();
  const path = String(body.path || '/').slice(0, 500);
  const title = body.title ? String(body.title).slice(0, 200) : null;
  const visible = body.visible !== false;
  const { section, issueKey } = describePath(path);
  const prev = await pool.query(`SELECT path FROM user_presence WHERE user_id = $1`, [userId]);
  const pathChanged = prev.rows[0]?.path !== path;
  await pool.query(
    `INSERT INTO user_presence (user_id, path, section, issue_key, page_title, visible, since, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       path = EXCLUDED.path, section = EXCLUDED.section, issue_key = EXCLUDED.issue_key,
       page_title = EXCLUDED.page_title, visible = EXCLUDED.visible, updated_at = NOW(),
       since = CASE WHEN user_presence.path IS DISTINCT FROM EXCLUDED.path THEN NOW() ELSE user_presence.since END`,
    [userId, path, section, issueKey, title, visible],
  );
  if (pathChanged) {
    await pool.query(
      `INSERT INTO user_activity_log (user_id, kind, section, issue_key, detail) VALUES ($1, 'view', $2, $3, $4)`,
      [userId, section, issueKey, issueKey ? `Opened ticket ${issueKey}` : `Opened ${section}`],
    );
  }
  pruneOccasionally();
}

/** Tab closed / signed out: drop them from "online now" right away. */
export async function clearPresence(userId: string) {
  await ensureTables();
  await pool.query(`UPDATE user_presence SET updated_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1`, [userId]);
}

// Write requests worth showing, in plain words. Anything not listed here
// (notification read-marks, preferences, reactions ...) is not logged.
const WRITE_RULES: { re: RegExp; methods: string[]; text: (m: RegExpMatchArray, method: string) => string }[] = [
  { re: /^issues$/, methods: ['POST'], text: () => 'Created a ticket' },
  { re: /^issues\/([^/]+)$/, methods: ['PATCH', 'PUT'], text: () => 'Updated the ticket' },
  { re: /^issues\/([^/]+)$/, methods: ['DELETE'], text: () => 'Deleted the ticket' },
  { re: /^issues\/([^/]+)\/comments$/, methods: ['POST'], text: () => 'Added a comment' },
  { re: /^comments\/([^/]+)$/, methods: ['PATCH', 'PUT'], text: () => 'Edited a comment' },
  { re: /^comments\/([^/]+)$/, methods: ['DELETE'], text: () => 'Deleted a comment' },
  { re: /^issues\/([^/]+)\/worklogs$/, methods: ['POST'], text: () => 'Logged work' },
  { re: /^issues\/([^/]+)\/attachments$/, methods: ['POST'], text: () => 'Added an attachment' },
  { re: /^issues\/([^/]+)\/department$/, methods: ['PATCH', 'PUT', 'POST'], text: () => 'Routed the ticket to another queue' },
  { re: /^issues\/([^/]+)\/links$/, methods: ['POST'], text: () => 'Linked tickets' },
  { re: /^issues\/([^/]+)\/watch$/, methods: ['POST', 'DELETE'], text: (_m, method) => method === 'DELETE' ? 'Stopped watching the ticket' : 'Started watching the ticket' },
  { re: /^issues\/([^/]+)\/sla-waiver$/, methods: ['POST', 'PATCH', 'DELETE'], text: () => 'Changed the SLA waiver' },
  { re: /^spaces$/, methods: ['POST'], text: () => 'Created a space' },
  { re: /^kb(\/.*)?$/, methods: ['POST', 'PATCH', 'PUT'], text: () => 'Edited a KB article' },
  { re: /^users\/([^/]+)$/, methods: ['PATCH', 'PUT'], text: () => 'Changed a user’s settings' },
];

async function issueKeyFor(ref: string): Promise<string | null> {
  if (ISSUE_KEY_RE.test(ref)) {
    const k = await pool.query(`SELECT COALESCE(cf_key, key) AS key FROM issues WHERE key = $1 OR cf_key = $1 LIMIT 1`, [ref.toUpperCase()]).catch(() => ({ rows: [] as any[] }));
    return k.rows[0]?.key ?? ref.toUpperCase();
  }
  const r = await pool.query(`SELECT COALESCE(cf_key, key) AS key FROM issues WHERE id = $1 LIMIT 1`, [ref]).catch(() => ({ rows: [] as any[] }));
  return r.rows[0]?.key ?? null;
}

/** Called after a successful write request. Never throws. */
export async function recordWriteActivity(userId: string, method: string, segments: string[], createdKey?: string | null) {
  try {
    const path = segments.join('/');
    for (const rule of WRITE_RULES) {
      if (!rule.methods.includes(method)) continue;
      const m = path.match(rule.re);
      if (!m) continue;
      await ensureTables();
      let issueKey: string | null = createdKey || null;
      if (!issueKey && segments[0] === 'issues' && segments[1]) issueKey = await issueKeyFor(decodeURIComponent(segments[1]));
      await pool.query(
        `INSERT INTO user_activity_log (user_id, kind, section, issue_key, detail) VALUES ($1, 'action', $2, $3, $4)`,
        [userId, issueKey ? 'Ticket' : null, issueKey, rule.text(m, method)],
      );
      return;
    }
  } catch (e: any) {
    console.error('[UserActivity] log failed:', e?.message || e);
  }
}

const ONLINE_WINDOW_SECONDS = 90;

/** Admin view: who is online now plus the recent activity feed. */
export async function getLiveActivity(opts: { userId?: string | null; limit?: number }) {
  await ensureTables();
  const limit = Math.min(500, Math.max(20, opts.limit || 200));
  const online = await pool.query(
    `SELECT p.user_id, p.path, p.section, p.issue_key, p.page_title, p.visible, p.since, p.updated_at,
            u."firstName", u."lastName", u.email, u.role,
            (u."avatarUrl" IS NOT NULL AND u."avatarUrl" <> '') AS has_avatar,
            i.summary AS issue_summary, s.name AS space_name,
            (SELECT a.detail FROM user_activity_log a WHERE a.user_id = p.user_id AND a.kind = 'action' ORDER BY a.at DESC LIMIT 1) AS last_action,
            (SELECT a.at FROM user_activity_log a WHERE a.user_id = p.user_id AND a.kind = 'action' ORDER BY a.at DESC LIMIT 1) AS last_action_at
     FROM user_presence p
     JOIN users u ON u.id = p.user_id
     LEFT JOIN LATERAL (SELECT summary FROM issues WHERE key = p.issue_key OR cf_key = p.issue_key LIMIT 1) i ON TRUE
     LEFT JOIN spaces s ON p.section LIKE 'Space %' AND UPPER(s.key) = SUBSTRING(p.section FROM 7)
     WHERE p.updated_at > NOW() - make_interval(secs => $1)
     ORDER BY p.visible DESC, p.updated_at DESC`,
    [ONLINE_WINDOW_SECONDS],
  );
  const params: any[] = [limit];
  let where = '';
  if (opts.userId) { params.push(opts.userId); where = `WHERE a.user_id = $2`; }
  const feed = await pool.query(
    `SELECT a.id, a.user_id, a.at, a.kind, a.section, a.issue_key, a.detail,
            u."firstName", u."lastName", i.summary AS issue_summary
     FROM user_activity_log a
     JOIN users u ON u.id = a.user_id
     LEFT JOIN LATERAL (SELECT summary FROM issues WHERE key = a.issue_key OR cf_key = a.issue_key LIMIT 1) i ON TRUE
     ${where}
     ORDER BY a.at DESC
     LIMIT $1`,
    params,
  );
  const name = (r: any) => `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.email || 'Unknown';
  return {
    serverTime: new Date().toISOString(),
    online: online.rows.map((r: any) => ({
      userId: r.user_id,
      name: name(r),
      role: r.role,
      avatarUrl: r.has_avatar ? `/api/users/${r.user_id}/avatar` : null,
      state: r.visible ? 'online' : 'away',
      path: r.path,
      section: r.space_name ? `${r.space_name} (space)` : r.section,
      issueKey: r.issue_key,
      issueSummary: r.issue_summary,
      since: r.since,
      lastSeen: r.updated_at,
      lastAction: r.last_action,
      lastActionAt: r.last_action_at,
    })),
    feed: feed.rows.map((r: any) => ({
      id: String(r.id),
      userId: r.user_id,
      name: name(r),
      at: r.at,
      kind: r.kind,
      section: r.section,
      issueKey: r.issue_key,
      issueSummary: r.issue_summary,
      detail: r.detail,
    })),
  };
}
