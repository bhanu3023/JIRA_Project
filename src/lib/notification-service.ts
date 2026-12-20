/**
 * notification-service.ts
 *
 * Jira-style email notifications for all ticket events.
 *
 * Events (same as Jira):
 *  - Issue Created        → assignee + reporter
 *  - Issue Assigned       → new assignee
 *  - Status Changed       → assignee + reporter
 *  - Comment Added        → assignee + reporter (not the commenter)
 *  - Issue Updated        → assignee + reporter
 *  - Issue Resolved       → reporter
 *  - Issue Deleted        → assignee + reporter
 */

import nodemailer from 'nodemailer';

// ── SMTP transporter (singleton) ──────────────────────────────────────────────
let _transporter: nodemailer.Transporter | null = null;
let smtpBrokenUntil = 0;
const SMTP_RETRY_COOLDOWN_MS = 10 * 60 * 1000;

function getTransporter() {
  if (_transporter) return _transporter;
  const user     = process.env.EMAIL_USER;
  const password = process.env.EMAIL_PASSWORD;
  if (!user || !password) return null;
  _transporter = nodemailer.createTransport({
    host:   process.env.SMTP_HOST || 'smtp.office365.com',
    port:   parseInt(process.env.SMTP_PORT || '587'),
    secure: process.env.SMTP_SECURE === 'true',
    auth:   { user, pass: password },
    tls:    { ciphers: 'SSLv3', rejectUnauthorized: false },
  });
  return _transporter;
}

const FROM_EMAIL = process.env.EMAIL_USER || 'leo@fuzebot.io';
const FROM_NAME  = process.env.EMAIL_FROM_NAME || 'CloudFuze Support';
const APP_URL    = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:8080';

// A pasted/embedded image in a comment gets a root-relative URL
// (/api/uploads/tmp/...) from the upload endpoint -- correct and working
// while viewing the ticket in the app (the browser resolves it against the
// current page), but broken the instant that same raw HTML is dropped into
// an email: recipients' mail clients have no base URL to resolve a
// relative path against, so the image just shows as a broken placeholder
// (confirmed for real -- a comment's pasted screenshots arrived as blank
// broken-image boxes in Outlook). The upload route itself needs no auth,
// so making the URL absolute is the whole fix.
function makeImageSrcsAbsolute(html: string): string {
  return html.replace(/(<img\b[^>]*\bsrc=["'])\/(?!\/)/gi, `$1${APP_URL}/`);
}

// makeImageSrcsAbsolute fixes the URL, but the URL was never actually the
// problem for Outlook specifically -- confirmed for real: the absolute URL
// loads correctly on its own (fetched directly, outside any mail client),
// yet Outlook still showed a blank box with "Some content in this message
// has been blocked because the sender isn't in your Safe senders list."
// That's Outlook's default block on REMOTE content in HTML email, applied
// to any external image URL regardless of whether the URL itself works --
// it's not fixable by changing the URL. The actual fix is to stop the image
// from being remote content at all: embed it as an inline CID attachment
// (part of the MIME message itself), which every major mail client renders
// unconditionally since there's no external fetch to block. Reads the file
// straight off local disk using the same path layout the upload/serving
// routes in jira-pg-api.ts use (uploads/tmp/<id>/<name> for pasted
// comment/description images, public/uploads/<name> for attachments) --
// falls back to leaving the (still-absolutized) remote src untouched for
// any image it can't find on disk, e.g. one hosted on some other domain.
async function embedImagesAsCid(html: string): Promise<{ html: string; attachments: Array<{ filename: string; content: Buffer; cid: string; contentType: string }> }> {
  const imgSrcRe = /<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
  const srcs = Array.from(new Set(Array.from(html.matchAll(imgSrcRe)).map(m => m[1])));
  if (!srcs.length) return { html, attachments: [] };

  const { readFile } = await import('fs/promises');
  const nodePath = await import('path');
  const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
  const attachments: Array<{ filename: string; content: Buffer; cid: string; contentType: string }> = [];
  const cidBySrc = new Map<string, string>();
  let idx = 0;

  for (const src of srcs) {
    let urlPath = src;
    try { urlPath = new URL(src, APP_URL).pathname; } catch { /* relative path, use as-is */ }
    const tmpMatch = urlPath.match(/^\/api\/uploads\/tmp\/([^/]+)\/([^/?#]+)/);
    const attachMatch = urlPath.match(/^\/uploads\/([^?#]+)/);
    let diskPath: string | null = null;
    let rootDir: string | null = null;
    try {
      if (tmpMatch) {
        rootDir = nodePath.resolve(process.cwd(), 'uploads', 'tmp');
        diskPath = nodePath.resolve(rootDir, tmpMatch[1], decodeURIComponent(tmpMatch[2]));
      } else if (attachMatch) {
        rootDir = nodePath.resolve(process.cwd(), 'public', 'uploads');
        diskPath = nodePath.resolve(rootDir, decodeURIComponent(attachMatch[1]));
      }
    } catch { diskPath = null; } // malformed %-encoding
    if (!diskPath || !rootDir) continue;
    // An encoded "../" (e.g. /uploads/..%2F..%2F.env) used to walk out of the
    // uploads folder and attach any server file -- .env included -- to the
    // notification email. Only files inside the uploads folder, and only
    // image types, are ever attached.
    if (!diskPath.startsWith(rootDir + nodePath.sep)) continue;
    if (!MIME[(diskPath.split('.').pop() || '').toLowerCase()]) continue;
    try {
      const buf = await readFile(diskPath);
      const ext = (diskPath.split('.').pop() || '').toLowerCase();
      const cid = `img${idx++}_${Date.now()}@neutara`;
      attachments.push({ filename: nodePath.basename(diskPath), content: buf, cid, contentType: MIME[ext] || 'application/octet-stream' });
      cidBySrc.set(src, cid);
    } catch { /* file missing on disk -- leave this one src untouched, falls back to a remote link */ }
  }
  if (!cidBySrc.size) return { html, attachments: [] };

  const out = html.replace(imgSrcRe, (full, srcVal) => {
    const cid = cidBySrc.get(srcVal);
    return cid ? full.replace(srcVal, `cid:${cid}`) : full;
  });
  return { html: out, attachments };
}

// ── Priority colors (same as Jira) ────────────────────────────────────────────
const PRIORITY_COLOR: Record<string, string> = {
  highest: '#FF0000',
  high:    '#FF7452',
  medium:  '#FF991F',
  low:     '#2684FF',
  lowest:  '#00B8D9',
};

const STATUS_COLOR: Record<string, string> = {
  todo:        '#64748B',
  in_progress: '#3B82F6',
  done:        '#10B981',
};

// ── Email HTML template ───────────────────────────────────────────────────────
function buildEmailHtml(opts: {
  title:      string;
  issueKey:   string;
  issueSummary: string;
  spaceKey:   string;
  spaceName:  string;
  eventLabel: string;
  eventColor: string;
  fields:     Array<{ label: string; value: string; color?: string }>;
  comment?:   string;
  actionUrl:  string;
}) {
  const fieldsHtml = opts.fields.map(f => `
    <tr>
      <td style="padding:6px 12px;color:#666;font-size:13px;width:130px;vertical-align:top;white-space:nowrap">${f.label}</td>
      <td style="padding:6px 12px;font-size:13px;color:${f.color || '#333'};font-weight:${f.color ? '600' : '400'}">${f.value || '—'}</td>
    </tr>`).join('');

  const commentHtml = opts.comment ? `
    <div style="margin:16px 0;padding:12px 16px;background:#f0f4ff;border-left:3px solid #3B82F6;border-radius:0 4px 4px 0">
      <p style="margin:0 0 4px;font-size:11px;color:#888;text-transform:uppercase;letter-spacing:0.5px">Comment</p>
      <p style="margin:0;font-size:14px;color:#333;white-space:pre-wrap">${opts.comment}</p>
    </div>` : '';

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,sans-serif">
  <div style="max-width:600px;margin:24px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.1)">

    <!-- Header -->
    <div style="background:#0052CC;padding:16px 24px;display:flex;align-items:center">
      <span style="color:white;font-size:18px;font-weight:bold">${FROM_NAME}</span>
    </div>

    <!-- Event banner -->
    <div style="background:${opts.eventColor};padding:10px 24px">
      <span style="color:white;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">${opts.eventLabel}</span>
    </div>

    <!-- Issue title -->
    <div style="padding:20px 24px 8px">
      <a href="${opts.actionUrl}" style="text-decoration:none">
        <span style="font-size:12px;color:#0052CC;font-weight:600">${opts.issueKey}</span>
        <h2 style="margin:4px 0 0;font-size:18px;color:#172B4D;line-height:1.3">${opts.issueSummary}</h2>
      </a>
      <p style="margin:4px 0 0;font-size:12px;color:#888">${opts.spaceName}</p>
    </div>

    <!-- Fields table -->
    <div style="padding:8px 24px">
      <table style="width:100%;border-collapse:collapse">
        ${fieldsHtml}
      </table>
    </div>

    ${commentHtml}

    <!-- CTA link -- deliberately a plain link, not a styled button. Confirmed
         for real: sending 3 otherwise-identical test HTML emails from this
         same (brand-new, low-reputation) sender, only the one with a styled
         background/padding/border-radius button never reached the mailbox
         at all (not even Junk) -- Defender for Office 365 quarantined it
         outright, the classic "click here" CTA-button shape being exactly
         the kind of thing anti-phishing scoring weighs heavily for an
         unproven sender. A plain underlined link with the same href got
         through fine. Not a guaranteed permanent fix (sender reputation
         scoring shifts over time, and this was a small sample), but the
         best evidence-based mitigation available without tenant admin
         access to allow-list the sender. Revert to a styled button once
         that's done and this sender has an established reputation. -->
    <div style="padding:16px 24px 24px">
      <a href="${opts.actionUrl}" style="color:#0052CC;font-size:14px;font-weight:600;text-decoration:underline">
        View Issue →
      </a>
    </div>

    <!-- Footer -->
    <div style="padding:12px 24px;background:#f4f5f7;border-top:1px solid #e8e8e8">
      <p style="margin:0;font-size:11px;color:#888">
        You received this because you are the assignee or reporter of this issue.<br/>
        ${APP_URL}
      </p>
    </div>
  </div>
</body>
</html>`;
}

// ── Get a Graph-Mail-scoped token from the stored refresh token ───────────────
// getValidAccessToken() returns an IMAP-scoped token (aud: outlook.office365.com)
// which cannot call graph.microsoft.com/sendMail (403). We must explicitly
// exchange the refresh token for a Graph-scoped token.
//
// Cached in memory per sender: this used to hit login.microsoftonline.com on
// EVERY single notification (even several in a row for the same sender within
// the same second), adding a full extra network round-trip to every send on
// top of the actual mail-send call. Access tokens are valid ~1hr; reuse until
// shortly before expiry instead of refreshing every time.
const graphTokenCache = new Map<string, { token: string; expiresAt: number }>();

async function getGraphMailToken(email: string): Promise<string | null> {
  const cached = graphTokenCache.get(email);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  try {
    const { getOAuthTokens } = await import('@/lib/oauth-service');
    const tokens = getOAuthTokens(email);
    if (!tokens?.refreshToken) return null;
    const clientId     = process.env.MICROSOFT_CLIENT_ID;
    const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
    if (!clientId || !clientSecret) return null;
    const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'refresh_token',
        client_id:     clientId,
        client_secret: clientSecret,
        refresh_token: tokens.refreshToken,
        scope:         'https://graph.microsoft.com/Mail.Send offline_access email openid profile',
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      console.error(`[Notification] Graph token refresh failed for ${email}: ${res.status} ${err.slice(0, 200)}`);
      return null;
    }
    const data = await res.json();
    if (!data.access_token) return null;
    // Refresh 2 minutes early rather than cutting it exactly at expiry.
    graphTokenCache.set(email, {
      token: data.access_token,
      expiresAt: Date.now() + (Number(data.expires_in || 3600) - 120) * 1000,
    });
    return data.access_token;
  } catch (e: any) {
    console.error('[Notification] getGraphMailToken error:', e?.message);
    return null;
  }
}

// ── Send via Microsoft Graph API (OAuth fallback when SMTP not configured) ─────
async function sendViaGraph(opts: { from: string; to: string[]; cc?: string[]; subject: string; html: string; text: string; inReplyTo?: string; attachments?: Array<{ filename: string; content: Buffer; cid: string; contentType: string }> }) {
  try {
    const { getOAuthTokens } = await import('@/lib/oauth-service');
    const tokens = getOAuthTokens(opts.from);
    if (!tokens) return false;
    // Always get a Graph-Mail-scoped token — IMAP tokens (aud: outlook.office365.com)
    // cannot call graph.microsoft.com/sendMail and return 403.
    const accessToken = await getGraphMailToken(opts.from);
    if (!accessToken) return false;

    // One recipient per Graph call (API has no multi-envelope send), but the
    // calls themselves don't depend on each other — firing them in parallel
    // instead of one-at-a-time is what actually lets a multi-recipient
    // notification (e.g. status change with 3 watchers) land in ~1 round-trip
    // instead of 3 serial ones.
    const failedRecipients: string[] = [];
    // With a CC list it's one email: everyone in To, the CC list in Cc, so
    // recipients see who else got it. Otherwise one email per recipient.
    const envelopes: string[][] = opts.cc?.length ? [opts.to] : opts.to.map((r) => [r]);
    await Promise.all(envelopes.map(async (group) => {
      const recipient = group.join(', ');
      const message: any = {
        subject: opts.subject,
        body: { contentType: 'HTML', content: opts.html },
        toRecipients: group.map((address) => ({ emailAddress: { address } })),
        ...(opts.cc?.length ? { ccRecipients: opts.cc.map((address) => ({ emailAddress: { address } })) } : {}),
        // Only affects how the sender shows up for recipients OUTSIDE this
        // mailbox's own Microsoft 365 tenant (e.g. customers on another
        // domain) — for internal-to-internal mail, Exchange resolves the
        // sender's display name from the mailbox's own directory entry and
        // ignores this field entirely, so this can't fix that case.
        from: { emailAddress: { name: FROM_NAME, address: opts.from } },
      };
      if (opts.attachments?.length) {
        message.attachments = opts.attachments.map(a => ({
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: a.filename,
          contentType: a.contentType,
          contentBytes: a.content.toString('base64'),
          isInline: true,
          contentId: a.cid,
        }));
      }
      // Thread the email into the original conversation
      if (opts.inReplyTo) {
        message.internetMessageHeaders = [
          { name: 'In-Reply-To', value: opts.inReplyTo },
          { name: 'References',  value: opts.inReplyTo },
        ];
      }
      const body = JSON.stringify({ message, saveToSentItems: false });
      // A 429 here is Microsoft's per-mailbox ApplicationThrottled limit,
      // not a real failure -- confirmed for real: sending the same
      // notification to several recipients at once (this whole loop runs in
      // parallel, see above) can trip one specific recipient's own
      // concurrency limit while every other recipient succeeds in the same
      // batch. This function used to just log that recipient's failure and
      // move on (still returning true overall), so the caller believed the
      // send succeeded and never fell through to another delivery path --
      // that recipient's email was silently lost for good. Retrying a
      // couple of times with a short backoff (honoring Retry-After when
      // Microsoft sends one) clears the large majority of these without
      // resorting to a slower/less-reliable fallback sender.
      let res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body,
      });
      // 429 is Microsoft's per-mailbox throttle (see comment above); 500/502/503/504
      // are transient gateway/server errors on Microsoft's end -- confirmed for real
      // during a burst send (14 notifications fired within the same ~minute): most
      // recipients got one of these and were never retried, so the email was dropped
      // for good even though sendViaGraph still reported overall success (see the
      // unconditional `return true` this replaced). Both classes clear on a short
      // retry the large majority of the time.
      for (let attempt = 0; (res.status === 429 || res.status >= 500) && attempt < 3; attempt++) {
        const retryAfterHeader = parseInt(res.headers.get('retry-after') || '', 10);
        const waitMs = (Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader * 1000 : 2000) * (attempt + 1);
        console.warn(`[Notification] Graph ${res.status === 429 ? 'throttled' : 'transient error'} for ${recipient}, retrying in ${waitMs}ms (attempt ${attempt + 1}/3)`);
        await new Promise(r => setTimeout(r, waitMs));
        res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body,
        });
      }
      if (res.ok || res.status === 202) {
        console.log(`[Notification] Sent via Graph: ${opts.subject} → ${recipient}`);
      } else {
        const err = await res.text().catch(() => '');
        console.error(`[Notification] Graph send failed for ${recipient}: ${res.status} ${err.slice(0, 200)}`);
        failedRecipients.push(recipient);
      }
    }));
    // Previously returned `true` here unconditionally -- any recipient that still
    // failed after retries was silently dropped, since the caller (sendNotification)
    // treats a `true` return as "fully sent" and never falls through to the global
    // SMTP account or another connected OAuth mailbox for anyone. Reporting failure
    // for the whole batch here means those real failures now actually get a second
    // delivery path tried, at the cost of a harmless duplicate email to whichever
    // recipients in the same batch already succeeded.
    if (failedRecipients.length) {
      console.error(`[Notification] Graph send incomplete for "${opts.subject}" -- still failing for: ${failedRecipients.join(', ')}`);
      return false;
    }
    return true;
  } catch (e: any) {
    console.error('[Notification] Graph send error:', e?.message);
    return false;
  }
}

// ── Find best sender email (any connected OAuth account) ───────────────────────
// Used for generic notifications with no ticket-specific inbox to send from
// (e.g. a @mention email) -- this used to just take whichever OAuth account
// connected FIRST (array order), with no regard for whether that's actually
// meant to be a shared sender identity. Whoever that happened to be (a real
// individual's personal mailbox, e.g. someone who connected email for an
// unrelated per-space reason) then became the "From" on every such
// notification -- and Microsoft Graph/Exchange typically shows the real
// mailbox's own configured display name to recipients regardless of the
// FROM_NAME this app puts in the send request, so it read as that person
// personally emailing, not "CloudFuze Support" as intended. Prefer an
// explicit override (DEFAULT_NOTIFICATION_SENDER) if set, then any connected
// account that looks like a shared/support mailbox by its address, before
// falling back to the old first-connected behavior as a last resort.
// Was a single pick with no fallback -- once the "best" account's refresh
// token expires (which it will, Microsoft expires them after 90 days of
// inactivity: confirmed for real on l1board@cloudfuze.com), every
// notification failed outright even though 100+ OTHER OAuth accounts were
// sitting connected in this same table, any one of which could have sent
// it. Returns a ranked list instead of one email so the caller can try the
// next candidate when one account's token turns out to be dead, rather than
// giving up the instant the single best-guess sender fails.
//
// Deliberately does NOT fall through to every connected account (used to,
// briefly) -- confirmed for real: with the intended shared sender
// (leo@fuzebot.io) never actually connected, that full fallback reached a
// real employee's own personal mailbox (joy.prakash@cloudfuze.com), and
// Microsoft Graph/Exchange shows a mailbox's own real display name to
// recipients regardless of the FROM_NAME this app requests -- so the
// notification arrived reading as that person personally emailing the
// customer, not "CloudFuze Support". Explicitly decided: better to skip a
// notification (logged, not silently lost) than have it appear to come
// from a random employee's real identity.
async function getSenderEmailCandidates(): Promise<string[]> {
  try {
    const { getAllOAuthEmails } = await import('@/lib/oauth-service');
    const emails = getAllOAuthEmails();
    const override = (process.env.DEFAULT_NOTIFICATION_SENDER || '').toLowerCase().trim();
    const sharedLooking = emails.filter((e) => /^(support|helpdesk|help-desk|l1board|noreply|no-reply|ticket)/i.test(e.split('@')[0]));
    const ordered = [
      ...(override && emails.includes(override) ? [override] : []),
      ...sharedLooking,
    ];
    return Array.from(new Set(ordered));
  } catch { return []; }
}

// ── Look up the inbox email address for a space (e.g. L1board@cloudfuze.com for CUSTM) ──
async function getInboxEmailForSpace(spaceKey: string): Promise<string | null> {
  if (!spaceKey) return null;
  try {
    const { pgPool: pool } = await import('@/lib/pg-pool');
    const row = await pool.query(
      `SELECT address FROM email_configs WHERE LOWER(space_key) = LOWER($1) LIMIT 1`,
      [spaceKey]
    );
    return row.rows[0]?.address || null;
  } catch { return null; }
}

// ── Look up emailthreadid + inbox email for a ticket in one query ──────────────
// A space can have more than one email_configs row (e.g. TESTIN/CloudFuze
// Board has both leo@fuzebot.io and no-reply@cloudfuze.info), and this join
// had no ORDER BY -- LIMIT 1 just took whatever order Postgres happened to
// return, which landed on no-reply@cloudfuze.info. Confirmed for real via
// the actual NDR bounce body: Microsoft rejects it outright with `550
// 5.1.8 Access denied, bad outbound sender` ("suspected of sending spam"),
// not a per-recipient problem -- EVERY notification sent from it bounces
// (assigned-to, status-changed, comment-reply, the queue DL emails, all of
// it), for every recipient, silently, since sendNotification's Graph send
// reports success immediately (Graph queues it) and the real rejection
// only arrives later as an NDR nothing reads. Excluding this specific
// confirmed-blocked sender so the lookup falls through to the other,
// working connected mailbox instead. If it's ever unblocked (or the org
// fixes/replaces it) and should be usable again, remove this exclusion.
const BLOCKED_SENDER_ADDRESSES = ['no-reply@cloudfuze.info'];

async function getTicketThreadInfo(issueKey: string): Promise<{ emailthreadid?: string; inboxEmail?: string }> {
  try {
    const { pgPool: pool } = await import('@/lib/pg-pool');
    const row = await pool.query(`
      SELECT i.emailthreadid, ec.address AS inbox_email
      FROM issues i
      JOIN spaces s ON i."spaceId" = s.id
      LEFT JOIN email_configs ec ON LOWER(ec.space_key) = LOWER(s.key)
        AND LOWER(ec.address) != ALL($2::text[])
      WHERE i.key = $1
      ORDER BY ec.created_at ASC
      LIMIT 1
    `, [issueKey, BLOCKED_SENDER_ADDRESSES]);
    return {
      emailthreadid: row.rows[0]?.emailthreadid || undefined,
      inboxEmail:    row.rows[0]?.inbox_email    || undefined,
    };
  } catch { return {}; }
}

// Fire-and-forget outcome log for the periodic notification-health-check
// email (see runNotificationHealthCheckScan in jira-pg-api.ts) -- that job
// has no other way to know whether sends are actually succeeding since
// console.log output isn't queryable from inside the running process.
// Never blocks or fails a real send: logging failures are swallowed.
async function logNotificationOutcome(success: boolean, subject: string, to: string[], method: string, error?: string) {
  try {
    const { pgPool: pool } = await import('@/lib/pg-pool');
    await pool.query(
      `INSERT INTO notification_log (id, success, subject, recipients, method, error, "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, NOW())`,
      [success, subject.slice(0, 500), to.join(', ').slice(0, 1000), method, error ? error.slice(0, 500) : null]
    );
  } catch { /* non-critical */ }
}

// ── Send helper ────────────────────────────────────────────────────────────────
// Priority: (1) the ticket's own linked mailbox via Graph — lands in a
// monitored inbox and threads correctly — (2) the single global SMTP
// account, (3) any other connected OAuth account. Previously the global SMTP
// branch always ran first (ignoring the ticket's own mailbox entirely) and
// unconditionally `return`ed even when the send failed, so a broken/blocked
// SMTP account (Microsoft 365 rejects legacy basic-auth SMTP for many
// tenants) silently dropped the notification instead of falling back —
// assignees and reporters got nothing, with no visible error.
export async function sendNotification(to: string[], subject: string, html: string, text: string, inReplyTo?: string, fromEmail?: string, attachments?: Array<{ filename: string; content: Buffer; cid: string; contentType: string }>, cc?: string[]): Promise<boolean> {
  const uniqueTo = Array.from(new Set(to.filter(Boolean)));
  // Optional CC list (one email, everyone visible), minus anyone already in To.
  const uniqueCc = Array.from(new Set((cc || []).filter(Boolean).map((e) => e.toLowerCase().trim()))).filter((e) => !uniqueTo.some((t) => t.toLowerCase() === e));
  if (!uniqueTo.length) return false;

  // Local/dev environments reuse the SAME production SMTP and OAuth mailbox
  // credentials with no separate test account — there is nothing else
  // stopping a local test run from emailing a real customer. That already
  // happened once: a local test of the @mention notification path sent a
  // real "mentioned you" email to a real customer's inbox. Only the actual
  // production deployment (NODE_ENV=production) may send for real; every
  // other environment logs what would have been sent instead of sending it.
  if (process.env.NODE_ENV !== 'production') {
    console.log(`[Notification] DEV MODE — would send "${subject}" to ${uniqueTo.join(', ')} (not actually sent)`);
    return false;
  }

  if (fromEmail) {
    const sentViaTicketInbox = await sendViaGraph({ from: fromEmail, to: uniqueTo, cc: uniqueCc, subject, html, text, inReplyTo, attachments });
    if (sentViaTicketInbox) { logNotificationOutcome(true, subject, uniqueTo, `graph:${fromEmail}`); return true; }
  }

  // A configured shared sender (DEFAULT_NOTIFICATION_SENDER, e.g.
  // no-reply@cloudfuze.com) goes out via Graph BEFORE the global SMTP
  // fallback below -- that SMTP account is a different domain entirely
  // (EMAIL_USER, e.g. leo@fuzebot.io) and was only ever a stand-in for
  // when no better sender was configured. Microsoft 365 tenants (like
  // cloudfuze.com's) block legacy basic-auth SMTP outright (see the
  // circuit-breaker comment below), so a cloudfuze.com shared mailbox can
  // only ever send through Graph/OAuth, never through this SMTP path --
  // it has to be tried up here, not as SMTP's fallback.
  const defaultSender = (process.env.DEFAULT_NOTIFICATION_SENDER || '').toLowerCase().trim();
  if (defaultSender && await sendViaGraph({ from: defaultSender, to: uniqueTo, cc: uniqueCc, subject, html, text, inReplyTo, attachments })) {
    logNotificationOutcome(true, subject, uniqueTo, `graph:${defaultSender}`);
    return true;
  }

  // Circuit breaker: a rejected SMTP login (bad password, or — as confirmed
  // in production — Microsoft 365 blocking legacy basic-auth SMTP tenant-wide)
  // still costs a full TLS handshake + AUTH round-trip before failing, on
  // EVERY single notification, before the working Graph fallback even starts.
  // Skip that doomed attempt for a cooldown after a real failure so sends
  // land fast; still retries periodically so it self-heals once SMTP is
  // actually fixed instead of staying skipped forever.
  const skipSmtp = smtpBrokenUntil > Date.now();
  const transporter = skipSmtp ? null : getTransporter();
  if (transporter) {
    try {
      const mailOpts: any = {
        from:    `"${FROM_NAME}" <${FROM_EMAIL}>`,
        to:      uniqueTo.join(', '),
        ...(uniqueCc.length ? { cc: uniqueCc.join(', ') } : {}),
        subject,
        html,
        text,
      };
      if (inReplyTo) {
        mailOpts.inReplyTo = inReplyTo;
        mailOpts.references = inReplyTo;
      }
      if (attachments?.length) {
        mailOpts.attachments = attachments.map(a => ({ filename: a.filename, content: a.content, cid: a.cid, contentType: a.contentType }));
      }
      await transporter.sendMail(mailOpts);
      console.log(`[Notification] Sent "${subject}" to ${uniqueTo.join(', ')} via SMTP (${FROM_EMAIL})`);
      smtpBrokenUntil = 0;
      logNotificationOutcome(true, subject, uniqueTo, `smtp:${FROM_EMAIL}`);
      return true;
    } catch (err: any) {
      console.error(`[Notification] SMTP send failed for "${subject}", trying OAuth fallback:`, err.message);
      smtpBrokenUntil = Date.now() + SMTP_RETRY_COOLDOWN_MS;
      // fall through instead of giving up — the notification still matters
    }
  }

  const candidates = await getSenderEmailCandidates();
  if (!candidates.length) {
    console.warn(`[Notification] Skipping "${subject}" — no working SMTP and no OAuth account connected`);
    logNotificationOutcome(false, subject, uniqueTo, 'none', 'No working SMTP and no OAuth account connected');
    return false;
  }
  // Try the shared-mailbox-looking account(s) first, then fall through to
  // any other connected account -- capped rather than trying all 100+, since
  // a token refresh attempt against a genuinely dead token still costs a
  // real network round trip; 10 candidates is enough to survive any one
  // (or several) accounts' tokens having quietly expired without turning a
  // single notification send into a long serial sweep of the whole table.
  for (const candidate of candidates.slice(0, 10)) {
    if (await sendViaGraph({ from: candidate, to: uniqueTo, cc: uniqueCc, subject, html, text, inReplyTo, attachments })) {
      logNotificationOutcome(true, subject, uniqueTo, `graph:${candidate}`);
      return true;
    }
  }
  console.error(`[Notification] All send methods failed for "${subject}" to ${uniqueTo.join(', ')}`);
  logNotificationOutcome(false, subject, uniqueTo, 'all-failed', 'All send methods failed (ticket inbox, default sender, SMTP, and every OAuth candidate)');
  return false;
}

function issueUrl(issueKey: string) {
  return `${APP_URL}/issues/${issueKey}`;
}

// ── Collect recipient emails (skip null/empty) ─────────────────────────────────
function recipients(...people: Array<{ email?: string | null } | null | undefined>): string[] {
  return Array.from(new Set(
    people
      .filter(Boolean)
      .map(p => (p?.email || '').toLowerCase().trim())
      .filter(e => e && e.includes('@'))
  ));
}

// ── Notification senders ──────────────────────────────────────────────────────

export async function notifyIssueCreated(issue: {
  key: string; cfKey?: string | null; summary: string; type: string; priority: string;
  spaceKey: string; spaceName: string;
  status: { name: string; category: string };
  assignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  description?: string | null;
  adminEmails?: string[];
}) {
  // Admins are appended on top of assignee/reporter (not the only path in)
  // so they see every new ticket across every space, not just ones they're
  // personally on -- previously this function only ever notified the
  // assignee/reporter, so an admin with no stake in a given ticket never
  // heard about it at all.
  const to = recipients(issue.assignee, issue.reporter, ...(issue.adminEmails || []).map(email => ({ email })));
  if (!to.length) return;

  const assigneeName = issue.assignee ? `${issue.assignee.firstName} ${issue.assignee.lastName}`.trim() : 'Unassigned';
  const reporterName = issue.reporter ? `${issue.reporter.firstName} ${issue.reporter.lastName}`.trim() : 'Unknown';
  const displayKey = issue.cfKey || issue.key;
  const inboxEmail = await getInboxEmailForSpace(issue.spaceKey);

  const html = buildEmailHtml({
    title:        'Issue Created',
    issueKey:     displayKey,
    issueSummary: issue.summary,
    spaceKey:     issue.spaceKey,
    spaceName:    issue.spaceName,
    eventLabel:   'New Issue Created',
    eventColor:   '#0052CC',
    fields: [
      { label: 'Ticket #', value: displayKey },
      { label: 'Type',     value: issue.type },
      { label: 'Priority', value: issue.priority, color: PRIORITY_COLOR[issue.priority.toLowerCase()] },
      { label: 'Status',   value: issue.status.name, color: STATUS_COLOR[issue.status.category] },
      { label: 'Assignee', value: assigneeName },
      { label: 'Reporter', value: reporterName },
    ],
    actionUrl: issueUrl(issue.key),
  });

  await sendNotification(
    to,
    `[${displayKey}] ${issue.summary}`,
    html,
    `New issue created: ${displayKey} - ${issue.summary}\nAssignee: ${assigneeName}\nView: ${issueUrl(issue.key)}`,
    undefined,
    inboxEmail || undefined,
  );
}

// Pre-Sales-Team: every new ticket goes to the whole team, not just the
// assignee, so nobody misses a request while the 2-hour acknowledgement
// clock is running.
export async function notifyPresalesTicketCreated(opts: {
  key: string; cfKey?: string | null; summary: string; spaceKey: string; spaceName: string;
  categoryLabel: string | null; priority: string; requesterName: string; teamEmails: string[];
}) {
  const to = Array.from(new Set(opts.teamEmails.filter(Boolean)));
  if (!to.length) return;
  const displayKey = opts.cfKey || opts.key;
  const inboxEmail = await getInboxEmailForSpace(opts.spaceKey);
  const category = opts.categoryLabel || 'Not set yet — please set it on the ticket';
  const html = buildEmailHtml({
    title:        'New Pre-Sales request',
    issueKey:     displayKey,
    issueSummary: opts.summary,
    spaceKey:     opts.spaceKey,
    spaceName:    opts.spaceName,
    eventLabel:   'New Pre-Sales request — acknowledge within 2 hours',
    eventColor:   '#0052CC',
    fields: [
      { label: 'Ticket #',     value: displayKey },
      { label: 'Category',     value: category },
      { label: 'Priority',     value: opts.priority, color: PRIORITY_COLOR[opts.priority.toLowerCase()] },
      { label: 'Requested by', value: opts.requesterName },
    ],
    actionUrl: issueUrl(opts.key),
  });
  await sendNotification(
    to,
    `[${displayKey}] New Pre-Sales request: ${opts.summary}`,
    html,
    `New Pre-Sales request ${displayKey}: ${opts.summary}\nCategory: ${category}\nRequested by: ${opts.requesterName}\nPlease acknowledge within 2 hours.\nView: ${issueUrl(opts.key)}`,
    undefined,
    inboxEmail || undefined,
  );
}

// Pre-Sales-Team: tells the sales rep who raised the request that Presales
// has picked it up -- who, and when -- with the Presales team copied.
// Threaded into the rep's original email when the ticket came from one.
export async function notifyPresalesAcknowledged(opts: {
  key: string; cfKey?: string | null; summary: string; spaceKey: string; spaceName: string;
  requesterEmail: string | null; acknowledgedByName: string; acknowledgedAt: Date; teamEmails: string[];
}) {
  if (!opts.requesterEmail) return;
  const displayKey = opts.cfKey || opts.key;
  const thread = await getTicketThreadInfo(opts.key);
  const inboxEmail = thread.inboxEmail || await getInboxEmailForSpace(opts.spaceKey);
  const when = opts.acknowledgedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';
  const cc = Array.from(new Set(opts.teamEmails.filter((e) => e && e.toLowerCase() !== opts.requesterEmail!.toLowerCase())));
  const html = buildEmailHtml({
    title:        'Your Pre-Sales request has been acknowledged',
    issueKey:     displayKey,
    issueSummary: opts.summary,
    spaceKey:     opts.spaceKey,
    spaceName:    opts.spaceName,
    eventLabel:   'Acknowledged by Pre-Sales',
    eventColor:   '#10B981',
    fields: [
      { label: 'Ticket #',        value: displayKey },
      { label: 'Acknowledged by', value: opts.acknowledgedByName },
      { label: 'Acknowledged at', value: when },
    ],
    actionUrl: issueUrl(opts.key),
  });
  await sendNotification(
    [opts.requesterEmail],
    `[${displayKey}] Acknowledged by Pre-Sales: ${opts.summary}`,
    html,
    `Your Pre-Sales request ${displayKey} (${opts.summary}) was acknowledged by ${opts.acknowledgedByName} on ${when}.\nView: ${issueUrl(opts.key)}`,
    thread.emailthreadid,
    inboxEmail || undefined,
    undefined,
    cc,
  );
}

export async function notifyIssueAssigned(issue: {
  key: string; cfKey?: string | null; summary: string; priority: string;
  spaceKey: string; spaceName: string;
  status: { name: string; category: string };
  assignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  previousAssignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  adminEmails?: string[];
}) {
  // Notify new assignee + reporter + admins
  const to = recipients(issue.assignee, issue.reporter, ...(issue.adminEmails || []).map(email => ({ email })));
  if (!to.length) return;

  const assigneeName = issue.assignee ? `${issue.assignee.firstName} ${issue.assignee.lastName}`.trim() : 'Unassigned';
  const prevName     = issue.previousAssignee ? `${issue.previousAssignee.firstName} ${issue.previousAssignee.lastName}`.trim() : 'Unassigned';
  // Every issue is shown to users ONLY by its CF-prefixed display key -- the
  // internal `key` column is a backend implementation detail. issueUrl() and
  // getTicketThreadInfo() still need the real internal key to route/query
  // correctly; everything the recipient actually reads uses displayKey.
  const displayKey = issue.cfKey || issue.key;
  const { emailthreadid, inboxEmail } = await getTicketThreadInfo(issue.key);

  const html = buildEmailHtml({
    title:        'Issue Assigned',
    issueKey:     displayKey,
    issueSummary: issue.summary,
    spaceKey:     issue.spaceKey,
    spaceName:    issue.spaceName,
    eventLabel:   'Issue Assigned',
    eventColor:   '#6554C0',
    fields: [
      { label: 'Assigned to',   value: assigneeName, color: '#0052CC' },
      { label: 'Previously',    value: prevName },
      { label: 'Priority',      value: issue.priority, color: PRIORITY_COLOR[issue.priority.toLowerCase()] },
      { label: 'Status',        value: issue.status.name },
    ],
    actionUrl: issueUrl(issue.key),
  });

  await sendNotification(
    to,
    `[${displayKey}] Assigned to ${assigneeName} - ${issue.summary}`,
    html,
    `${displayKey} has been assigned to ${assigneeName}.\nView: ${issueUrl(issue.key)}`,
    emailthreadid,
    inboxEmail,
  );
}

export async function notifyStatusChanged(issue: {
  key: string; cfKey?: string | null; summary: string; priority: string;
  spaceKey: string; spaceName: string;
  oldStatus: { name: string; category: string };
  newStatus: { name: string; category: string };
  assignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  changedBy?: { email?: string | null; firstName?: string; lastName?: string } | null;
  adminEmails?: string[];
}) {
  const changerEmail = (issue.changedBy as any)?.email?.toLowerCase() || '';
  // Don't notify the person who made the change (no self-spam) -- this also
  // means an admin who changed the status themselves won't get an email
  // about their own action, same as assignee/reporter never do.
  const to = recipients(issue.assignee, issue.reporter, ...(issue.adminEmails || []).map(email => ({ email })))
    .filter(e => e !== changerEmail);
  if (!to.length) return;

  const changedByName = issue.changedBy ? `${issue.changedBy.firstName} ${issue.changedBy.lastName}`.trim() : 'Someone';
  const isResolved = ['done'].includes(issue.newStatus.category);
  const assigneeName = issue.assignee ? `${issue.assignee.firstName} ${issue.assignee.lastName}`.trim() : 'Unassigned';
  const reporterName = issue.reporter ? `${issue.reporter.firstName} ${issue.reporter.lastName}`.trim() : null;
  const displayKey = issue.cfKey || issue.key;
  const { emailthreadid, inboxEmail } = await getTicketThreadInfo(issue.key);

  const html = buildEmailHtml({
    title:        'Status Changed',
    issueKey:     displayKey,
    issueSummary: issue.summary,
    spaceKey:     issue.spaceKey,
    spaceName:    issue.spaceName,
    eventLabel:   isResolved ? 'Issue Resolved' : 'Status Changed',
    eventColor:   isResolved ? '#10B981' : '#FF991F',
    // Three distinct roles were easy to blur together with only "Assigned
    // to"/"Changed by" shown -- who originally raised the ticket (reporter)
    // never appeared at all, so a reader had to infer it, or mistake
    // "Changed by" (whoever just made THIS status change) for the reporter.
    // Explicit "Raised by" makes all three unambiguous in one glance.
    fields: [
      { label: 'Status',      value: `${issue.oldStatus.name}  →  ${issue.newStatus.name}`, color: STATUS_COLOR[issue.newStatus.category] },
      ...(reporterName ? [{ label: 'Raised by', value: reporterName }] : []),
      { label: 'Assigned to', value: assigneeName, color: '#0052CC' },
      { label: 'Changed by',  value: changedByName },
      { label: 'Priority',    value: issue.priority, color: PRIORITY_COLOR[issue.priority.toLowerCase()] },
    ],
    actionUrl: issueUrl(issue.key),
  });

  const subject = isResolved
    ? `[${displayKey}] Resolved - ${issue.summary}`
    : `[${displayKey}] Status changed to "${issue.newStatus.name}" - ${issue.summary}`;

  await sendNotification(
    to,
    subject,
    html,
    `${displayKey} status changed: ${issue.oldStatus.name} → ${issue.newStatus.name}\nView: ${issueUrl(issue.key)}`,
    emailthreadid,
    inboxEmail,
  );
}

export async function notifyCommentAdded(issue: {
  key: string; cfKey?: string | null; summary: string;
  spaceKey: string; spaceName: string;
  status: { name: string; category: string };
  assignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  comment: { body: string; author?: { email?: string | null; firstName?: string; lastName?: string } | null };
  adminEmails?: string[];
}) {
  const commenterEmail = (issue.comment.author?.email || '').toLowerCase();
  const reporterEmail  = (issue.reporter?.email || '').toLowerCase();
  // Assignee gets notified unless they wrote the comment
  const assigneeEmails = recipients(issue.assignee).filter(e => e !== commenterEmail);
  // Reporter (customer) gets notified unless THEY wrote the comment (no echo back)
  const reporterEmails = (reporterEmail && reporterEmail !== commenterEmail) ? [reporterEmail] : [];
  // Admins get notified unless one of them wrote the comment
  const adminRecipientEmails = (issue.adminEmails || []).map(e => e.toLowerCase()).filter(e => e !== commenterEmail);
  const to = Array.from(new Set([...assigneeEmails, ...reporterEmails, ...adminRecipientEmails])).filter(Boolean);
  if (!to.length) return;

  const displayKey = issue.cfKey || issue.key;
  // Threading uses the In-Reply-To/References headers built from
  // emailthreadid (a real Message-ID), not the subject text, so changing the
  // subject's key format here doesn't fork existing reply threads.
  const { emailthreadid: sourceMessageId, inboxEmail } = await getTicketThreadInfo(issue.key);

  // Send a plain reply email — just the comment text, no full ticket
  // template — so it looks like a normal email reply the recipient can
  // reply back to. That plainness meant the body alone gave no clue WHO
  // wrote the comment or WHICH ticket it was on beyond the subject line
  // (invisible once quoted deeper in a thread, or read out of context on a
  // phone) -- a small attribution header fixes that without turning this
  // back into the full templated notification.
  // Pasted images are embedded as inline CID attachments (see
  // embedImagesAsCid) instead of linked by URL -- Outlook and other clients
  // block remote <img> content by default until the sender is trusted, even
  // when the URL itself works fine, so a linked image showed as a blank
  // "blocked content" box on the recipient's first email from this sender.
  // makeImageSrcsAbsolute still runs afterward as a fallback for any image
  // embedImagesAsCid couldn't find on disk (e.g. already deleted).
  const commenterName = issue.comment.author
    ? `${issue.comment.author.firstName || ''} ${issue.comment.author.lastName || ''}`.trim() || issue.comment.author.email || 'Someone'
    : 'Someone';
  const { html: embeddedBody, attachments } = await embedImagesAsCid(issue.comment.body);
  // Kept deliberately lightweight (not the full buildEmailHtml card with its
  // own header/footer/CTA section) -- this needs to still read as a normal
  // reply-able email, not a branded notification, so hitting Reply naturally
  // adds another comment. But "lightweight" doesn't have to mean bare: an
  // avatar initial, a highlighted comment body, and a real "View ticket"
  // link give it the same visual polish as this app's other templates
  // without the heavier multi-section shell that would make a plain reply
  // feel out of place.
  // Table-based layout, not flexbox -- Outlook desktop (this app's primary
  // client, per its Graph API / outlook.office365.com integration) renders
  // HTML email through Word's engine, which doesn't support display:flex at
  // all; it would silently drop the side-by-side avatar+text layout and
  // stack them as separate blocks instead. Tables are the actual reliable
  // cross-client layout primitive for HTML email.
  const commenterInitials = (commenterName.match(/\b\w/g) || ['?']).slice(0, 2).join('').toUpperCase();
  const commentHtml = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1a1a1a;max-width:600px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;padding-bottom:12px;border-bottom:1px solid #e8e8e8;width:100%">` +
    `<tr>` +
    `<td style="width:42px;vertical-align:top"><span style="display:inline-block;width:32px;height:32px;line-height:32px;border-radius:50%;background:#0052CC;color:#fff;font-size:12px;font-weight:700;text-align:center">${commenterInitials}</span></td>` +
    `<td style="vertical-align:middle;font-size:13px;color:#555">` +
    // Names and summaries are user-typed text: escaped so they can't add
    // markup (fake links/buttons) to an email sent from the company mailbox.
    `<b style="color:#172B4D">${escapeHtml(commenterName)}</b> commented on ` +
    `<a href="${issueUrl(issue.key)}" style="color:#0052CC;text-decoration:none;font-weight:600">[${escapeHtml(String(displayKey))}] ${escapeHtml(String(issue.summary || ''))}</a>` +
    `</td>` +
    `</tr>` +
    `</table>` +
    `<div style="padding:14px 16px;background:#f7f9fc;border-left:3px solid #0052CC;border-radius:0 6px 6px 0;margin:0 0 16px">` +
    `${makeImageSrcsAbsolute(embeddedBody)}` +
    `</div>` +
    `<a href="${issueUrl(issue.key)}" style="display:inline-block;font-size:12.5px;font-weight:600;color:#0052CC;text-decoration:none">View ticket [${displayKey}] →</a>` +
    `</div>`;
  const commentText = `${commenterName} commented on [${displayKey}] ${issue.summary}:\n\n${issue.comment.body.replace(/<[^>]+>/g, '')}`;

  await sendNotification(
    to,
    `Re: [${displayKey}] ${issue.summary}`,
    commentHtml,
    commentText,
    sourceMessageId,
    inboxEmail,
    attachments,
  );
}

export async function notifyIssueUpdated(issue: {
  key: string; cfKey?: string | null; summary: string; priority: string;
  spaceKey: string; spaceName: string;
  status: { name: string; category: string };
  assignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  updatedBy?: { firstName?: string; lastName?: string } | null;
  changes: Array<{ field: string; from: string; to: string }>;
  adminEmails?: string[];
}) {
  const to = recipients(issue.assignee, issue.reporter, ...(issue.adminEmails || []).map(email => ({ email })));
  if (!to.length) return;

  const updatedByName = issue.updatedBy ? `${issue.updatedBy.firstName} ${issue.updatedBy.lastName}`.trim() : 'Someone';
  const displayKey = issue.cfKey || issue.key;
  const { emailthreadid, inboxEmail } = await getTicketThreadInfo(issue.key);

  const changeFields = issue.changes.map(c => ({
    label: c.field,
    value: `${c.from || '(empty)'}  →  ${c.to || '(empty)'}`,
  }));

  const html = buildEmailHtml({
    title:        'Issue Updated',
    issueKey:     displayKey,
    issueSummary: issue.summary,
    spaceKey:     issue.spaceKey,
    spaceName:    issue.spaceName,
    eventLabel:   'Issue Updated',
    eventColor:   '#FF991F',
    fields: [
      { label: 'Updated by', value: updatedByName },
      ...changeFields,
    ],
    actionUrl: issueUrl(issue.key),
  });

  await sendNotification(
    to,
    `[${displayKey}] Updated by ${updatedByName} - ${issue.summary}`,
    html,
    `${displayKey} was updated by ${updatedByName}.\nView: ${issueUrl(issue.key)}`,
    emailthreadid,
    inboxEmail,
  );
}

export async function notifyIssueDeleted(issue: {
  key: string; cfKey?: string | null; summary: string;
  spaceKey: string; spaceName: string;
  assignee?: { email?: string | null; firstName?: string; lastName?: string } | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  deletedBy?: { firstName?: string; lastName?: string } | null;
}) {
  const to = recipients(issue.assignee, issue.reporter);
  if (!to.length) return;

  const deletedByName = issue.deletedBy ? `${issue.deletedBy.firstName} ${issue.deletedBy.lastName}`.trim() : 'Someone';
  const displayKey = issue.cfKey || issue.key;

  const html = buildEmailHtml({
    title:        'Issue Deleted',
    issueKey:     displayKey,
    issueSummary: issue.summary,
    spaceKey:     issue.spaceKey,
    spaceName:    issue.spaceName,
    eventLabel:   'Issue Deleted',
    eventColor:   '#EF4444',
    fields: [
      { label: 'Deleted by', value: deletedByName },
      { label: 'Board',      value: issue.spaceName },
    ],
    actionUrl: `${APP_URL}/spaces/${issue.spaceKey}`,
  });

  await sendNotification(
    to,
    `[${displayKey}] Deleted - ${issue.summary}`,
    html,
    `${displayKey} was deleted by ${deletedByName}.`,
  );
}

export async function notifyUnassignedTicket(opts: {
  issueKey: string;
  issueSummary: string;
  spaceKey: string;
  spaceName: string;
  department?: string | null;
  reporter?: { email?: string | null; firstName?: string; lastName?: string } | null;
  leadEmails: string[];
}) {
  if (!opts.leadEmails.length) return;

  const reporterName = opts.reporter
    ? `${opts.reporter.firstName || ''} ${opts.reporter.lastName || ''}`.trim() || opts.reporter.email || 'Unknown'
    : 'Unknown';
  const queueLabel = opts.department ? ` (Queue: ${opts.department})` : '';

  const html = buildEmailHtml({
    title:        'Unassigned Ticket',
    issueKey:     opts.issueKey,
    issueSummary: opts.issueSummary,
    spaceKey:     opts.spaceKey,
    spaceName:    opts.spaceName,
    eventLabel:   '⚠ Ticket Not Assigned',
    eventColor:   '#F59E0B',
    fields: [
      { label: 'Ticket',   value: opts.issueKey },
      { label: 'Board',    value: opts.spaceName + queueLabel },
      { label: 'Reporter', value: reporterName },
      { label: 'Assignee', value: 'None — needs attention', color: '#EF4444' },
    ],
    actionUrl: issueUrl(opts.issueKey),
  });

  await sendNotification(
    opts.leadEmails,
    `[${opts.issueKey}] Unassigned ticket needs attention - ${opts.issueSummary}`,
    html,
    `Ticket ${opts.issueKey} was created without an assignee${queueLabel}.\nPlease assign it: ${issueUrl(opts.issueKey)}`,
  );
  console.log(`[Notification] Unassigned alert for ${opts.issueKey} → leads: ${opts.leadEmails.join(', ')}`);
}

export async function notifyMentioned(opts: {
  mentionedEmail: string;
  mentionedName: string;
  mentionedBy: string;
  issueKey: string;
  issueSummary: string;
  spaceKey: string;
  spaceName: string;
  commentPreview: string;
  // By explicit request: admins should see every mention, not just
  // ticket-lifecycle events (create/assign/status-change/comment already
  // include them everywhere else -- this was the one deliberate exception,
  // since "You were mentioned" is personally addressed to the one person
  // and wouldn't make sense verbatim for someone else). Sent as its own,
  // separately-worded ("X mentioned Y", third person) email rather than
  // just adding admins to the same recipient list, so an admin never gets
  // an email claiming they were personally mentioned when they weren't.
  adminEmails?: string[];
}) {
  if (!opts.mentionedEmail) return;
  const html = buildEmailHtml({
    title:        'You were mentioned',
    issueKey:     opts.issueKey,
    issueSummary: opts.issueSummary,
    spaceKey:     opts.spaceKey,
    spaceName:    opts.spaceName,
    eventLabel:   'Mentioned',
    eventColor:   '#8B5CF6',
    fields: [
      { label: 'Mentioned by', value: opts.mentionedBy },
      { label: 'Board',        value: opts.spaceName },
    ],
    comment:   makeImageSrcsAbsolute(opts.commentPreview),
    actionUrl: issueUrl(opts.issueKey),
  });
  await sendNotification(
    [opts.mentionedEmail],
    `[${opts.issueKey}] ${opts.mentionedBy} mentioned you - ${opts.issueSummary}`,
    html,
    `${opts.mentionedBy} mentioned you in ${opts.issueKey}:\n\n${opts.commentPreview}\n\nView: ${issueUrl(opts.issueKey)}`,
  );

  const adminTo = (opts.adminEmails || []).filter(
    (e) => e && e.toLowerCase() !== opts.mentionedEmail.toLowerCase()
  );
  if (adminTo.length) {
    const adminHtml = buildEmailHtml({
      title:        'Mention',
      issueKey:     opts.issueKey,
      issueSummary: opts.issueSummary,
      spaceKey:     opts.spaceKey,
      spaceName:    opts.spaceName,
      eventLabel:   'Mentioned',
      eventColor:   '#8B5CF6',
      fields: [
        { label: 'Mentioned by',   value: opts.mentionedBy },
        { label: 'Mentioned',      value: opts.mentionedName },
        { label: 'Board',          value: opts.spaceName },
      ],
      comment:   makeImageSrcsAbsolute(opts.commentPreview),
      actionUrl: issueUrl(opts.issueKey),
    });
    await sendNotification(
      adminTo,
      `[${opts.issueKey}] ${opts.mentionedBy} mentioned ${opts.mentionedName} - ${opts.issueSummary}`,
      adminHtml,
      `${opts.mentionedBy} mentioned ${opts.mentionedName} in ${opts.issueKey}:\n\n${opts.commentPreview}\n\nView: ${issueUrl(opts.issueKey)}`,
    ).catch(() => {});
  }
}

export async function notifySLABreach(opts: {
  issueKey: string;
  issueSummary: string;
  spaceKey: string;
  spaceName: string;
  slaName: string;
  minsLeft: number;
  assigneeEmails: string[];
}) {
  if (!opts.assigneeEmails.length) return;
  const inboxEmail = await getInboxEmailForSpace(opts.spaceKey);
  const isBreached = opts.minsLeft <= 0;
  const timeLabel  = isBreached ? 'SLA Breached' : `SLA breaching in ${opts.minsLeft} min`;
  const eventColor = isBreached ? '#EF4444' : '#F59E0B';

  const html = buildEmailHtml({
    title:        timeLabel,
    issueKey:     opts.issueKey,
    issueSummary: opts.issueSummary,
    spaceKey:     opts.spaceKey,
    spaceName:    opts.spaceName,
    eventLabel:   isBreached ? '🔴 SLA BREACHED' : `⚠ SLA Warning — ${opts.minsLeft} min left`,
    eventColor,
    fields: [
      { label: 'SLA Policy', value: opts.slaName },
      { label: 'Board',      value: opts.spaceName },
      { label: 'Status',     value: isBreached ? 'BREACHED' : `${opts.minsLeft} minutes remaining`, color: eventColor },
    ],
    actionUrl: issueUrl(opts.issueKey),
  });

  await sendNotification(
    opts.assigneeEmails,
    `[${opts.issueKey}] ${timeLabel}: ${opts.slaName} — ${opts.issueSummary}`,
    html,
    `${timeLabel} for ${opts.issueKey}.\nSLA: ${opts.slaName}\nView: ${issueUrl(opts.issueKey)}`,
    undefined,
    inboxEmail || undefined,
  );
  console.log(`[Notification] SLA breach alert for ${opts.issueKey} → ${opts.assigneeEmails.join(', ')}`);
}

// A KB article or Release Note (same underlying table, distinguished by
// `kind`) going live is an org-wide announcement, not a per-ticket event --
// unlike every other notify* above (a handful of people tied to one
// ticket), the recipient list here can be the WHOLE active user base.
// Sends one email PER recipient (never one email with everyone in the same
// To: field) so a large org-wide send never exposes the full recipient
// list to every other recipient -- the one meaningful privacy difference
// from this file's other broadcast-shaped sends, all of which are small
// enough (a few people on one ticket) that this was never a concern there.
export async function notifyKbArticlePublished(opts: {
  articleId: string;
  title: string;
  kind: 'article' | 'release';
  authorName: string;
  summary?: string | null;
  recipientEmails: string[];
}) {
  const uniqueEmails = Array.from(new Set(opts.recipientEmails.filter(Boolean)));
  if (!uniqueEmails.length) return;

  const typeLabel = opts.kind === 'release' ? 'Release Note' : 'KB Article';
  const articleUrl = `${APP_URL}/kb?id=${opts.articleId}`;
  const summaryHtml = opts.summary
    ? `<p style="margin:12px 0 0;font-size:14px;color:#444;line-height:1.5">${opts.summary}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,sans-serif">
  <div style="max-width:600px;margin:24px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.1)">
    <div style="background:#0052CC;padding:16px 24px">
      <span style="color:white;font-size:18px;font-weight:bold">${FROM_NAME}</span>
    </div>
    <div style="background:#059669;padding:10px 24px">
      <span style="color:white;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">📣 New ${typeLabel} Published</span>
    </div>
    <div style="padding:20px 24px">
      <a href="${articleUrl}" style="text-decoration:none">
        <h2 style="margin:0;font-size:18px;color:#172B4D;line-height:1.3">${opts.title}</h2>
      </a>
      <p style="margin:8px 0 0;font-size:13px;color:#888">Published by ${opts.authorName}</p>
      ${summaryHtml}
    </div>
    <div style="padding:0 24px 24px">
      <a href="${articleUrl}" style="color:#0052CC;font-size:14px;text-decoration:none">View ${typeLabel.toLowerCase()} →</a>
    </div>
    <div style="padding:16px 24px;background:#f9fafb;border-top:1px solid #eee">
      <p style="margin:0;font-size:11px;color:#999">${APP_URL}</p>
    </div>
  </div>
</body>
</html>`;

  const text = `New ${typeLabel} published by ${opts.authorName}: ${opts.title}\n${opts.summary ? opts.summary + '\n' : ''}View: ${articleUrl}`;
  const subject = `New ${typeLabel}: ${opts.title}`;

  for (const email of uniqueEmails) {
    await sendNotification([email], subject, html, text);
  }
  console.log(`[Notification] ${typeLabel} published "${opts.title}" → ${uniqueEmails.length} recipients`);
}

function escapeHtml(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/**
 * KB approval workflow emails: the request sent to the author's manager, and
 * the approved / changes-requested outcome sent back to the author.
 */
export async function notifyKbApproval(opts: {
  recipientEmails: string[];
  event: 'requested' | 'approved' | 'rejected';
  articleId: string;
  title: string;
  kind: 'article' | 'release';
  actorName: string;
  note?: string | null;
}) {
  const uniqueEmails = Array.from(new Set(opts.recipientEmails.filter(Boolean)));
  if (!uniqueEmails.length) return;

  const typeLabel = opts.kind === 'release' ? 'Release Note' : 'KB Article';
  const articleUrl = `${APP_URL}/kb?id=${opts.articleId}`;
  const copy = {
    requested: { banner: 'Approval needed', color: '#D97706', subject: `Approval needed: ${opts.title}`, line: `${opts.actorName} submitted this ${typeLabel.toLowerCase()} for your approval. It will be published only after you approve it.`, link: 'Review and approve →' },
    approved:  { banner: 'Approved and published', color: '#059669', subject: `Approved: ${opts.title}`, line: `${opts.actorName} approved your ${typeLabel.toLowerCase()}. It is now published.`, link: `View ${typeLabel.toLowerCase()} →` },
    rejected:  { banner: 'Changes requested', color: '#DC2626', subject: `Changes requested: ${opts.title}`, line: `${opts.actorName} did not approve your ${typeLabel.toLowerCase()}. It is back in your drafts.`, link: `Open ${typeLabel.toLowerCase()} →` },
  }[opts.event];
  const noteHtml = opts.note
    ? `<p style="margin:12px 0 0;padding:10px 12px;background:#f4f5f7;border-radius:6px;font-size:14px;color:#444;line-height:1.5">${escapeHtml(opts.note)}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,sans-serif">
  <div style="max-width:600px;margin:24px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.1)">
    <div style="background:#0052CC;padding:16px 24px">
      <span style="color:white;font-size:18px;font-weight:bold">${FROM_NAME}</span>
    </div>
    <div style="background:${copy.color};padding:10px 24px">
      <span style="color:white;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">${copy.banner}</span>
    </div>
    <div style="padding:20px 24px">
      <a href="${articleUrl}" style="text-decoration:none">
        <h2 style="margin:0;font-size:18px;color:#172B4D;line-height:1.3">${escapeHtml(opts.title)}</h2>
      </a>
      <p style="margin:8px 0 0;font-size:14px;color:#444;line-height:1.5">${escapeHtml(copy.line)}</p>
      ${noteHtml}
    </div>
    <div style="padding:0 24px 24px">
      <a href="${articleUrl}" style="color:#0052CC;font-size:14px;text-decoration:none">${copy.link}</a>
    </div>
    <div style="padding:16px 24px;background:#f9fafb;border-top:1px solid #eee">
      <p style="margin:0;font-size:11px;color:#999">${APP_URL}</p>
    </div>
  </div>
</body>
</html>`;

  const text = `${copy.line}\n${opts.title}\n${opts.note ? `Note: ${opts.note}\n` : ''}${articleUrl}`;
  for (const email of uniqueEmails) {
    await sendNotification([email], copy.subject, html, text);
  }
  console.log(`[Notification] KB approval ${opts.event} "${opts.title}" → ${uniqueEmails.length} recipients`);
}
