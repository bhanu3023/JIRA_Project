/**
 * POST /api/email/receive
 *
 * THE MAIN EMAIL WEBHOOK — handles both new tickets and threaded replies.
 * Creates issues directly in PostgreSQL so they appear on the board immediately.
 *
 * Thread detection order:
 *   1. In-Reply-To header  → look up in message index
 *   2. References header   → scan for [TICKET-ID] pattern
 *   3. Subject             → scan for [TICKET-ID] pattern
 *   → If match: append as COMMENT  (no new ticket)
 *   → If no match: create NEW ticket in PostgreSQL
 *
 * Body: { from, to, cc?, subject, body, messageId?, inReplyTo?, references?, attachments? }
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getValidAccessToken } from '@/lib/oauth-service';
import { stripQuotedContent, sanitizeEmailHtml } from '@/lib/email-service';
import { sanitizeRichText } from '@/lib/sanitize-rich-text';
import { isInternalCall, requireUser, canManageAnyEmail } from '@/lib/admin-auth';
import { isPresalesDept, detectPresalesWorkType } from '@/lib/presales';

export const runtime = 'nodejs';

// ── In-memory message-ID → issue key index (survives hot-reload via globalThis) ──
declare global { var __emailMsgIndex: Map<string, string> | undefined; }
if (!globalThis.__emailMsgIndex) globalThis.__emailMsgIndex = new Map();

function rid() {
  return Math.random().toString(36).slice(2, 11);
}

/** Get a Graph-API-scoped token (different audience from IMAP token) */
async function getGraphToken(email: string): Promise<string | null> {
  const { getOAuthTokens } = await import('@/lib/oauth-service');
  const tokens = getOAuthTokens(email);
  if (!tokens?.refreshToken) return null;

  const clientId     = process.env.MICROSOFT_CLIENT_ID!;
  const clientSecret = process.env.MICROSOFT_CLIENT_SECRET!;
  if (!clientId || !clientSecret) return null;

  const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type:    'refresh_token',
      client_id:     clientId,
      client_secret: clientSecret,
      refresh_token: tokens.refreshToken,
      scope:         'https://graph.microsoft.com/Mail.Send offline_access',
    }),
  });
  if (!res.ok) {
    console.error('[AutoReply] Graph token refresh failed:', res.status, await res.text().catch(() => ''));
    return null;
  }
  const data = await res.json();
  return data.access_token || null;
}

/** Send auto-reply — tries Graph API first, falls back to SMTP OAuth2 */
async function sendGraphAutoReply(opts: {
  toAddress: string;
  fromEmail: string;
  subject: string;
  issueKey: string;
  sk: string;
  messageId?: string;
}) {
  // Local/dev environments share the same production OAuth mailbox
  // credentials with no separate test account — nothing else stops a local
  // test from auto-replying to whoever "sent" the test email. Only the
  // actual production deployment may send for real. This guards the direct
  // Graph sendMail call below too, not just the sendAutoReply() fallbacks
  // (which are already guarded in email-service.ts).
  if (process.env.NODE_ENV !== 'production') {
    console.log(`[AutoReply] DEV MODE — would reply to ${opts.fromEmail} for ticket ${opts.issueKey} (not actually sent)`);
    return;
  }

  // Mailboxes connected with no per-mailbox sign-in at all (tenant-wide Graph
  // app-only access, see oauth-service.ts's getGraphAppOnlyToken) have no
  // stored refresh token for getGraphToken/getValidAccessToken below to find
  // — check for that up front instead of falling through this function's
  // per-mailbox-token branches, which would always correctly conclude "no
  // token" and silently skip the reply.
  try {
    const { pgPool: poolAr } = await import('@/lib/pg-pool');
    const { rows } = await poolAr.query(`SELECT auth_mode FROM email_configs WHERE LOWER(address) = LOWER($1)`, [opts.toAddress]);
    if (rows[0]?.auth_mode === 'app_only') {
      const { sendAutoReply } = await import('@/lib/email-service');
      const appUrlAr   = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:8080';
      await sendAutoReply({
        smtp: { host: 'smtp.office365.com', port: 587, secure: false, user: opts.toAddress, password: '', appOnly: true },
        from: opts.toAddress,
        to: opts.fromEmail,
        subject: opts.subject,
        issueKey: opts.issueKey,
        issueUrl: `${appUrlAr}/issues/${opts.issueKey}`,
        autoReplyText: 'Thank you for contacting us. We have received your request and will get back to you shortly.',
        inReplyTo: opts.messageId,
        references: opts.messageId,
      });
      console.log(`[AutoReply] Sent via app-only Graph access (${opts.toAddress}) to ${opts.fromEmail} → ticket ${opts.issueKey}`);
      return;
    }
  } catch (e) {
    console.error('[AutoReply] app_only lookup/send failed, falling back to per-mailbox token path:', e);
  }

  // Try Graph token first; if consent not granted, fall back to IMAP access token via SMTP
  let accessToken = await getGraphToken(opts.toAddress);
  let useSmtpFallback = false;
  if (!accessToken) {
    const { getValidAccessToken } = await import('@/lib/oauth-service');
    accessToken = await getValidAccessToken(opts.toAddress).catch(() => null);
    useSmtpFallback = true;
  }
  const appUrl   = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:8080';
  const issueUrl = `${appUrl}/issues/${opts.issueKey}`;

  const domain   = opts.toAddress.split('@')[1] || 'cloudfuze.com';
  const fromName = process.env.EMAIL_FROM_NAME || 'CloudFuze Support';

  const autoReplyText = 'Thank you for contacting us. We have received your request and will get back to you shortly.';

  // If no OAuth Graph token — use OAuth IMAP token via SMTP (sends FROM the inbox email)
  if (!accessToken || useSmtpFallback) {
    if (accessToken) {
      // Send from the connected inbox email using OAuth SMTP
      const { sendAutoReply } = await import('@/lib/email-service');
      await sendAutoReply({
        smtp: { host: 'smtp.office365.com', port: 587, secure: false, user: opts.toAddress, password: '', oauthAccessToken: accessToken },
        from: opts.toAddress,
        to: opts.fromEmail,
        subject: opts.subject,
        issueKey: opts.issueKey,
        issueUrl,
        autoReplyText,
        inReplyTo: opts.messageId,
        references: opts.messageId,
        outboundMessageId: `<reply_${Date.now()}@${domain}>`,
      });
      console.log(`[AutoReply] Sent via OAuth SMTP (${opts.toAddress}) to ${opts.fromEmail} → ticket ${opts.issueKey}`);
    } else {
      // Last resort: configured SMTP credentials
      const smtpUser = process.env.EMAIL_USER;
      const smtpPass = process.env.EMAIL_PASSWORD;
      if (smtpUser && smtpPass) {
        const { sendAutoReply } = await import('@/lib/email-service');
        await sendAutoReply({
          smtp: { host: process.env.SMTP_HOST || 'smtp.office365.com', port: parseInt(process.env.SMTP_PORT || '587'), secure: false, user: smtpUser, password: smtpPass },
          from: smtpUser,
          to: opts.fromEmail,
          subject: opts.subject,
          issueKey: opts.issueKey,
          issueUrl,
          autoReplyText,
          inReplyTo: opts.messageId,
          references: opts.messageId,
          outboundMessageId: `<reply_${Date.now()}@${domain}>`,
        });
        console.log(`[AutoReply] Sent via SMTP fallback (${smtpUser}) to ${opts.fromEmail} → ticket ${opts.issueKey}`);
      } else {
        console.warn('[AutoReply] No token and no SMTP credentials — skipping auto-reply');
      }
    }
    return;
  }

  const replySubject = `Re: ${opts.subject.replace(/^Re:\s*/i, '')} [${opts.issueKey}]`;

  const htmlBody = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.1)">
      <div style="background:#0052CC;padding:16px 24px">
        <span style="color:white;font-size:18px;font-weight:bold">${fromName}</span>
      </div>
      <div style="background:#10B981;padding:8px 24px">
        <span style="color:white;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Ticket Created Successfully</span>
      </div>
      <div style="padding:24px;background:#f9f9f9">
        <p style="color:#333;font-size:14px;margin:0 0 16px">${autoReplyText}</p>
        <div style="margin:0 0 20px;padding:16px;background:#fff;border:1px solid #e0e0e0;border-radius:6px;border-left:4px solid #0052CC">
          <p style="margin:0;color:#888;font-size:11px;text-transform:uppercase;letter-spacing:0.5px">Your Support Ticket</p>
          <p style="margin:8px 0 0;font-size:22px;font-weight:bold;color:#0052CC">${opts.issueKey}</p>
          <p style="margin:6px 0 0;color:#555;font-size:13px">📌 ${opts.subject}</p>
          <p style="margin:12px 0 0">
            <a href="${issueUrl}" style="display:inline-block;background:#0052CC;color:white;padding:8px 16px;border-radius:4px;text-decoration:none;font-size:13px;font-weight:600">View Ticket →</a>
          </p>
        </div>
        <p style="color:#666;font-size:13px;margin:0 0 8px">Our team will review your request and get back to you as soon as possible.</p>
        <p style="color:#888;font-size:12px;margin:0">
          💬 <strong>Reply to this email</strong> to add a comment to your ticket.<br/>
          🔖 Ticket reference: <strong>${opts.issueKey}</strong>
        </p>
      </div>
      <div style="padding:12px 24px;background:#f0f0f0;border-top:1px solid #e0e0e0">
        <p style="margin:0;font-size:11px;color:#999">${fromName} · <a href="${appUrl}" style="color:#0052CC;text-decoration:none">${appUrl}</a></p>
      </div>
    </div>`;

  const message: any = {
    subject: replySubject,
    body: { contentType: 'HTML', content: htmlBody },
    toRecipients: [{ emailAddress: { address: opts.fromEmail.replace(/.*<(.+)>/, '$1').trim() } }],
  };

  // Add threading headers so it appears in the same thread
  if (opts.messageId) {
    message.internetMessageHeaders = [
      { name: 'In-Reply-To', value: opts.messageId },
      { name: 'References',  value: opts.messageId },
    ];
  }

  const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type':  'application/json',
    },
    body: JSON.stringify({ message, saveToSentItems: true }),
  });

  if (res.ok || res.status === 202) {
    console.log(`[AutoReply] Sent reply to ${opts.fromEmail} → ticket ${opts.issueKey}`);
  } else {
    const err = await res.text().catch(() => '');
    console.error(`[AutoReply] Graph API error ${res.status}:`, err);
  }
}

/** Extract ticket key like L1BOAR-123 from a string */
function extractTicketKey(text: string): string | null {
  const m = text?.match(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/);
  return m ? m[1] : null;
}

/**
 * Normalize a subject line for loose thread matching: strips any number of
 * leading Re:/Fw:/Fwd: prefixes (in any order/casing) and a trailing
 * bracketed suffix, then lowercases. Used as a fallback when a reply/forward
 * doesn't carry a matching In-Reply-To/References header and doesn't match
 * the strict "^Re: <exact summary>" check -- confirmed for real: many
 * delayed replies (hours to days later) arrived as "Fw:" only, with no
 * prefix at all, or with the threading headers dropped by a mail client,
 * and fell through every other match layer into creating a brand new ticket
 * instead of being added as a comment on the original.
 */
function normalizeSubject(s: string): string {
  return String(s || '')
    .replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, '')
    .replace(/\s*\[[^\]]*\]\s*$/, '')
    .trim()
    .toLowerCase();
}

/**
 * Persistent email-thread index: thread_key -> ticket key, where thread_key
 * is "conv:<Outlook conversation id>" or an RFC Message-ID. Every message we
 * file (new ticket or reply comment) adds its keys, so later replies match
 * no matter which message in the thread they answer, who sends them, or
 * how many restarts happened in between. First ticket for a key wins.
 */
let threadIndexReady: Promise<void> | null = null;
async function ensureThreadIndex(): Promise<void> {
  if (!threadIndexReady) {
    threadIndexReady = (async () => {
      const { pgPool: p } = await import('@/lib/pg-pool');
      await p.query(`CREATE TABLE IF NOT EXISTS email_thread_index (
        thread_key TEXT PRIMARY KEY,
        issue_key  TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
    })().catch((e) => { threadIndexReady = null; throw e; });
  }
  return threadIndexReady;
}
async function lookupThreadIndex(keys: string[]): Promise<string | null> {
  if (!keys.length) return null;
  try {
    await ensureThreadIndex();
    const { pgPool: p } = await import('@/lib/pg-pool');
    const res = await p.query(
      `SELECT issue_key FROM email_thread_index WHERE thread_key = ANY($1::text[]) ORDER BY created_at ASC LIMIT 1`,
      [keys],
    );
    return res.rows[0]?.issue_key ?? null;
  } catch (e: any) {
    console.error('[EmailWebhook] Thread index lookup failed:', e?.message || e);
    return null;
  }
}
async function addToThreadIndex(keys: string[], issueKey: string): Promise<void> {
  const clean = Array.from(new Set(keys.map((k) => k.trim()).filter(Boolean)));
  if (!clean.length || !issueKey) return;
  try {
    await ensureThreadIndex();
    const { pgPool: p } = await import('@/lib/pg-pool');
    await p.query(
      `INSERT INTO email_thread_index (thread_key, issue_key)
       SELECT k, $2 FROM UNNEST($1::text[]) AS k
       ON CONFLICT (thread_key) DO NOTHING`,
      [clean, issueKey],
    );
  } catch (e: any) {
    console.error('[EmailWebhook] Thread index save failed:', e?.message || e);
  }
}

/** Determine spaceKey from the "to" email address */
function spaceKeyFromEmail(toEmail: string): string {
  // First check mock emailAddresses store
  try {
    const { getStore } = require('@/lib/jira-dev-mock') as any;
    // getStore is not exported, so we use the emailAddresses via processInboundEmail indirectly
  } catch {}
  // Derive from email prefix: l1board@... → L1BOAR (use first 6 chars of prefix)
  const prefix = toEmail.split('@')[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Return full prefix — PostgreSQL will verify if space exists
  return prefix;
}

/**
 * Clean an email body for storage as a ticket description.
 * Preserves images (data: URLs), links, and formatting exactly as seen in the email.
 */
function cleanMimeBody(raw: string): string {
  if (!raw) return '';

  const looksLikeHtml = /<[a-zA-Z]/.test(raw);

  // If it looks like raw MIME (starts with a boundary or Content-* header),
  // strip all MIME structure first before deciding HTML vs plain text
  const looksLikeMime = /^--[^\s]|^content-type:/i.test(raw.trimStart());
  if (looksLikeMime) {
    // Extract body using the same robust MIME parser used by the IMAP poller
    const { stripQuotedContent: sqc } = require('@/lib/email-service');
    // Build a minimal RFC 2822 wrapper so extractBodyFromRawMessage can parse it
    // (It needs a blank-line separator at the top)
    const wrapped = '\r\n' + raw; // prepend fake blank header section
    // Fall through to plain-text path after stripping MIME
    const mimeStripped = raw
      .split('\n')
      .filter((line: string) => {
        const t = line.trim();
        if (/^--[^\s]/.test(t)) return false; // boundary lines
        if (/^content-(type|transfer-encoding|disposition|description|id):/i.test(t)) return false;
        if (/^mime-version:/i.test(t)) return false;
        if (/^[A-Za-z0-9+/]{40,}={0,2}$/.test(t)) return false; // base64 blobs
        return true;
      })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!mimeStripped) return '';
    const autoLinkFn = (t: string) => {
      // Auto-link https?:// and www. URLs in plain text
      let out = t.replace(/(https?:\/\/[^\s<>"')\]]+)/gi, url => {
        const clean = url.replace(/[.,;!?]+$/, '');
        return `<a href="${clean}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;">${clean}</a>`;
      });
      out = out.replace(/(^|[\s(])(www\.[a-zA-Z0-9-]{2,}\.[a-zA-Z]{2,}[^\s<>"')\]]*)/gi, (_, pre, url) => {
        const clean = url.replace(/[.,;!?]+$/, '');
        return `${pre}<a href="https://${clean}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;">${clean}</a>`;
      });
      return out;
    };
    return stripJiraNotificationLeakage(
      mimeStripped.split('\n\n')
        .map((p: string) => p.trim() ? `<p>${autoLinkFn(p.trim().replace(/\n/g, '<br/>'))}</p>` : '')
        .filter(Boolean).join('')
    );
  }

  if (looksLikeHtml) {
    // ── HTML body: full sanitize pipeline ─────────────────────────────────
    let h = sanitizeEmailHtml(raw);

    // Strip block-level elements (p, div, td, li) whose TEXT content
    // is purely a Jira notification line: "[KEY-NNN] ... - Jira"
    // BUT only if the block does NOT contain a real <a href="..."> link —
    // if it has a href link, the user intentionally included it and we must keep it.
    h = h.replace(
      /<(p|div|td|li|span)([^>]*)>([\s\S]*?)<\/\1>/gi,
      (full, tag, attrs, inner) => {
        // If the block contains a real hyperlink → always keep it
        if (/href=["']https?:/i.test(inner)) return full;
        const visible = inner.replace(/<[^>]+>/g, '').trim();
        // Pure Jira notification text with NO link: starts [KEY-NNN] ends - Jira
        if (/^\[?[A-Z][A-Z0-9]+-\d+\]/.test(visible) && /[-|]\s*Jira\s*$/.test(visible)) {
          return '';
        }
        return full;
      }
    );

    // Clean up orphan closing </a> tags — scan forward, remove any </a>
    // that has no matching opening <a ...> before it.
    h = h.replace(/(<\/a>\s*){2,}/gi, '</a>'); // deduplicate consecutive </a>
    let depth = 0;
    h = h.replace(/<\/?a[\s>]/gi, (tag) => {
      if (/^<a[\s>]/i.test(tag)) { depth++; return tag; }
      // closing </a>
      if (depth > 0) { depth--; return tag; }
      return ''; // orphan </a> — remove it
    });

    return h;
  }

  // ── Plain-text body ────────────────────────────────────────────────────
  // Strip quoted/forwarded content
  let text = stripQuotedContent(raw);

  // Strip Jira notification boilerplate lines
  text = stripJiraNotificationLeakage(text);

  // Remove stray base64 blobs
  text = text.split('\n')
    .filter(line => !/^[A-Za-z0-9+/]{40,}={0,2}$/.test(line.trim()))
    .join('\n');

  // Collapse blank lines
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return '';

  // Auto-link URLs — catches https://, http://, and www. links
  const autoLink = (t: string) => {
    let out = t.replace(/(https?:\/\/[^\s<>"')\]]+)/gi, url => {
      const clean = url.replace(/[.,;!?]+$/, '');
      return `<a href="${clean}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;">${clean}</a>`;
    });
    out = out.replace(/(^|[\s(])(www\.[a-zA-Z0-9-]{2,}\.[a-zA-Z]{2,}[^\s<>"')\]]*)/gi, (_, pre, url) => {
      const clean = url.replace(/[.,;!?]+$/, '');
      return `${pre}<a href="https://${clean}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;">${clean}</a>`;
    });
    return out;
  };

  return text.split('\n\n')
    .map(para => para.trim() ? `<p>${autoLink(para.trim().replace(/\n/g, '<br/>'))}</p>` : '')
    .filter(Boolean)
    .join('');
}

/**
 * Strip Jira notification email content that leaks into forwarded bodies.
 * Patterns like:
 *   [IN-2333] SkyTide | Chat - Teams | Space stuck in In-progress. - Jira
 *   [L1BOAR-45] Some issue title - Jira
 * These are standalone lines/paragraphs that are purely Jira email subjects.
 */
function stripJiraNotificationLeakage(text: string): string {
  if (!text) return text;

  // Remove standalone lines that match "[TICKET-NNN] ... - Jira" pattern
  // (Jira notification email subjects)
  const cleaned = text
    .split('\n')
    .filter(line => {
      const t = line.replace(/<[^>]+>/g, '').trim(); // strip HTML tags for matching
      // Pure Jira notification line: starts with [KEY-NNN] and ends with "- Jira" or "| Jira"
      if (/^\[?[A-Z][A-Z0-9]+-\d+\]/.test(t) && /[\-|]\s*Jira\s*$/.test(t)) return false;
      // Line that is just a ticket key like "[IN-2333]"
      if (/^\[?[A-Z][A-Z0-9]+-\d+\]?\s*$/.test(t)) return false;
      return true;
    })
    .join('\n');

  // Also strip whole <p> blocks that are purely Jira notification content
  return cleaned.replace(
    /<p[^>]*>\s*(?:<[^>]+>)*\s*\[?[A-Z][A-Z0-9]+-\d+\][\s\S]*?[\-|]\s*Jira\s*(?:<[^>]+>)*\s*<\/p>/gi,
    ''
  );
}

export async function POST(req: NextRequest) {
  // Only this server's own mail pollers (which send the per-process internal
  // secret) and logged-in email managers (the space settings "send test
  // email" panel) may post here. Before, anyone on the internet could post
  // a fake email and have it saved as a comment under any staff member's
  // name, or create tickets.
  if (!isInternalCall(req)) {
    const auth = await requireUser(req);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!(await canManageAnyEmail(auth.userId, auth.role))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  let from = '', to = '', cc = '', subject = '', body = '', messageId = '', inReplyTo = '', references = '', conversationId = '';
  let attachments: any[] = [];

  try {
    const contentType = req.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      from       = String(form.get('from')    || form.get('sender')    || '');
      to         = String(form.get('to')      || form.get('recipient') || '');
      cc         = String(form.get('cc')      || '');
      subject    = String(form.get('subject') || '(no subject)');
      // Prefer HTML body (preserves links) — fall back to plain text
      body       = String(form.get('body-html') || form.get('html') || form.get('text') || form.get('body-plain') || '');
      messageId  = String(form.get('message-id') || form.get('Message-Id') || '');
      inReplyTo  = String(form.get('in-reply-to') || '');
      references = String(form.get('references') || '');
    } else {
      const raw = await req.json().catch(() => ({})) as Record<string, unknown>;
      from       = String(raw.from       || '');
      to         = String(raw.to         || '');
      cc         = String(raw.cc         || '');
      subject    = String(raw.subject    || '(no subject)');
      // Prefer HTML body (has clickable links) over plain text
      body       = String(raw.bodyHtml || raw.body || '');
      messageId  = raw.messageId  ? String(raw.messageId)  : '';
      inReplyTo  = raw.inReplyTo  ? String(raw.inReplyTo)  : '';
      references = Array.isArray(raw.references) ? raw.references.join(' ') : String(raw.references || '');
      conversationId = raw.conversationId ? String(raw.conversationId).trim() : '';
      attachments = (raw.attachments as any[]) || [];
    }
  } catch (err) {
    return NextResponse.json({ ok: false, error: 'Failed to parse body' }, { status: 400 });
  }

  // Extract clean email address from "Display Name <email@domain>" format
  const extractEmail = (addr: string) => {
    const m = addr.match(/<([^>]+)>/);
    return (m ? m[1] : addr).trim().toLowerCase();
  };

  // Extract display name from "Display Name <email@domain>" format
  const extractDisplayName = (addr: string): string => {
    const m = addr.match(/^"?([^"<]+?)"?\s*</);
    return m ? m[1].trim() : '';
  };

  const toRaw     = to.trim();
  const toAddress = extractEmail(toRaw);
  const fromEmail = extractEmail(from);
  const fromDisplayName = extractDisplayName(from); // e.g. "QA Agent" from "QA Agent <qa@test.com>"
  const senderDomain = fromEmail.split('@')[1] || '';

  console.log(`[EmailReceive] to="${toRaw}" → toAddress="${toAddress}" from="${fromEmail}"`);

  // ── 1. Determine spaceKey + department from the "to" address ────────────
  let spaceKey = '';
  let emailDepartment: string | null = null;

  // 1a. In-memory mock store (fallback only — DB below takes priority)
  let mockSpaceKey = '';
  try {
    const mockModule = await import('@/lib/jira-dev-mock');
    const { getEmailAddressSpaceKey, getEmailAddressRecord } = mockModule as any;
    if (typeof getEmailAddressSpaceKey === 'function') {
      mockSpaceKey = getEmailAddressSpaceKey(toAddress) || '';
    }
    if (typeof getEmailAddressRecord === 'function') {
      const rec = getEmailAddressRecord(toAddress);
      if (rec?.department) emailDepartment = rec.department;
    }
  } catch {}

  // 1b. DB lookup — always runs, takes priority over mock store
  try {
    const { pgPool: pool } = await import('@/lib/pg-pool');
    await pool.query(`ALTER TABLE email_configs ADD COLUMN IF NOT EXISTS department TEXT`).catch(() => {});
    const dbRow = await pool.query(
      `SELECT space_key, department FROM email_configs WHERE LOWER(address) = $1 LIMIT 1`,
      [toAddress]
    );
    if (dbRow.rows[0]) {
      spaceKey = dbRow.rows[0].space_key;
      if (dbRow.rows[0].department) emailDepartment = dbRow.rows[0].department;
      console.log(`[EmailReceive] Found space via DB config: ${spaceKey}${emailDepartment ? ` dept:${emailDepartment}` : ''}`);
    }
  } catch (e) {
    console.error('[EmailReceive] DB lookup failed:', e);
  }

  // 1b2. Team addresses with no mailbox of their own (distribution lists).
  // Their mail is copied into each member's mailbox, which the pollers
  // already read -- but the "to" address (the list) had no queue mapped,
  // so every such email was dropped as "Space not found". Confirmed for
  // real: presalesteam (a DL, no mailbox) reached vimalesh/vignesh/nivas'
  // inboxes and was thrown away, while Pre-Sales tickets came only from an
  // old Jira automation that drops replies. email_aliases maps a list
  // address to a space + queue. Checked against every recipient (To + Cc),
  // and used whenever the direct address doesn't lead to a real space
  // (a personal mailbox's own row points at a space that doesn't exist).
  let isListAlias = false;
  const ccAddresses = cc.split(',').map((a) => extractEmail(a)).filter((a) => a.includes('@'));
  const resolveListAlias = async (): Promise<boolean> => {
    try {
      const { pgPool: pool } = await import('@/lib/pg-pool');
      await pool.query(`CREATE TABLE IF NOT EXISTS email_aliases (
        address TEXT PRIMARY KEY, space_key TEXT NOT NULL, department TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
      const candidates = Array.from(new Set([toAddress, ...ccAddresses].filter(Boolean)));
      const r = await pool.query(
        `SELECT address, space_key, department FROM email_aliases WHERE LOWER(address) = ANY($1::text[]) LIMIT 1`,
        [candidates]
      );
      if (!r.rows[0]) return false;
      spaceKey = r.rows[0].space_key;
      emailDepartment = r.rows[0].department || null;
      isListAlias = true;
      console.log(`[EmailReceive] Team address ${r.rows[0].address} -> space ${spaceKey}${emailDepartment ? ` dept:${emailDepartment}` : ''}`);
      return true;
    } catch (e) {
      console.error('[EmailReceive] email_aliases lookup failed:', e);
      return false;
    }
  };
  if (!spaceKey) await resolveListAlias();

  // 1c. Fall back to mock store if DB had no match
  if (!spaceKey && mockSpaceKey) {
    spaceKey = mockSpaceKey;
    console.log(`[EmailReceive] Using mock store spaceKey: ${spaceKey}`);
  }

  // 1d. Derive from email local-part as last resort
  if (!spaceKey) {
    spaceKey = toAddress.split('@')[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
    console.log(`[EmailReceive] Derived spaceKey from prefix: ${spaceKey}`);
  }

  // ── 2. Verify the space exists in PostgreSQL ──────────────────────────────
  let space = await db.space.findFirst({
    where: { key: { equals: spaceKey, mode: 'insensitive' } },
    include: { statuses: { orderBy: { order: 'asc' } } },
  });
  // The direct address led nowhere real (e.g. a personal mailbox whose own
  // row points at a non-existent space) -- a team address among the
  // recipients may still map this email to a queue.
  if (!space && !isListAlias && await resolveListAlias()) {
    space = await db.space.findFirst({
      where: { key: { equals: spaceKey, mode: 'insensitive' } },
      include: { statuses: { orderBy: { order: 'asc' } } },
    });
  }

  if (!space) {
    console.error(`[EmailWebhook] Space not found for key "${spaceKey}" (to: ${toAddress})`);
    // This lookup is deterministic on the recipient address — it will not
    // start succeeding on its own, only if an admin deliberately configures
    // a matching space later (rare). Marking it processed anyway (instead of
    // the normal "leave unprocessed, retry next poll" behavior for transient
    // failures) stops every poller cycle from re-fetching this same message
    // — attachments and all — forever. Without this, every personal/business
    // email in a polled inbox that will never map to a ticket space (payslips,
    // Teams notifications, unrelated threads) got re-processed every single
    // poll cycle across every mailbox, indefinitely — a continuously growing
    // background load that was severe enough to stall the whole app.
    if (messageId) {
      const mid = messageId.trim();
      const processedIds: Set<string> = (globalThis as any).__processedMsgIds || new Set();
      processedIds.add(mid);
      (globalThis as any).__processedMsgIds = processedIds;
      try {
        const { pgPool: pool } = await import('@/lib/pg-pool');
        await pool.query(
          `INSERT INTO processed_emails (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING`,
          [mid]
        );
      } catch { /* non-critical */ }
    }
    (globalThis as any).__lastWebhookResult = { ok: false, permanent: true };
    return NextResponse.json({ ok: false, permanent: true, reason: `No space found for ${toAddress} (spaceKey: ${spaceKey})` });
  }

  const sk = space.key; // use canonical key from DB

  // ── 3. Thread detection — is this a reply to an existing ticket? ──────────
  let existingTicketKey: string | null = null;

  // 3a. Check ticket key pattern in headers/subject (catches replies to auto-reply)
  const allHeaders = [inReplyTo, references, subject].join(' ');
  existingTicketKey = extractTicketKey(allHeaders);

  // 3a2. Persistent thread index: the Outlook conversation id (same for every
  // message in a thread) and every message id we've already filed under a
  // ticket -- the original email AND each reply. Graph often leaves out
  // In-Reply-To/References for mail sent inside the company, and replies
  // come from different people with "RE:"/"FW:" subjects, so before this a
  // reply to a Pre-Sales-Team thread regularly became a brand-new ticket.
  // Unlike the in-memory index below, this survives restarts/deploys.
  const threadKeys = [
    conversationId ? `conv:${conversationId}` : '',
    inReplyTo.trim(),
    ...references.split(/\s+/).map((s) => s.trim()),
  ].filter(Boolean);
  if (!existingTicketKey && threadKeys.length) {
    existingTicketKey = await lookupThreadIndex(threadKeys);
    if (existingTicketKey) console.log(`[EmailWebhook] Thread index match → ${existingTicketKey}`);
  }

  // 3b. If no ticket key found, check in-memory message-ID index
  //     This catches replies to the ORIGINAL inbound email (no [TICKET-KEY] in subject)
  if (!existingTicketKey && inReplyTo) {
    const fromIndex = globalThis.__emailMsgIndex!.get(inReplyTo.trim());
    if (fromIndex) existingTicketKey = fromIndex;
  }
  // Also scan all message IDs in References header
  if (!existingTicketKey && references) {
    for (const ref of references.split(/\s+/)) {
      const found = globalThis.__emailMsgIndex!.get(ref.trim());
      if (found) { existingTicketKey = found; break; }
    }
  }

  // 3c. Also search DB via raw SQL for issues whose emailThreadId matches inReplyTo or References
  if (!existingTicketKey) {
    const msgIdsToCheck = [inReplyTo, ...references.split(/\s+/)].map(s => s.trim()).filter(Boolean);
    if (msgIdsToCheck.length > 0) {
      try {
        const { pgPool: p } = await import('@/lib/pg-pool');
        for (const mid of msgIdsToCheck) {
          const res = await p.query(`SELECT key FROM issues WHERE "emailthreadid" = $1 LIMIT 1`, [mid]);
          if (res.rows[0]) { existingTicketKey = res.rows[0].key; break; }
        }
      } catch { /* non-critical */ }
    }
  }

  // 3d. Subject-based fallback: "Re: <summary>" → find ticket in same space with that summary
  //     Catches replies to the original email when no messageId is stored
  //     Any sender (on a DL thread the reply usually comes from someone other
  //     than the original sender), prefixes like "RE: FW:" and a "[CF-…]" tag
  //     ignored on both sides, last 60 days of this space only.
  if (!existingTicketKey && /^\s*(re|fw|fwd)\s*:/i.test(subject)) {
    const baseSubject = normalizeSubject(subject);
    if (baseSubject.length >= 4) {
      try {
        const { pgPool: p } = await import('@/lib/pg-pool');
        const likeArg = '%' + baseSubject.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
        // When the email belongs to a queue (e.g. Pre-Sales-Team), only match
        // tickets of that queue -- a ticket moved on to another team still
        // counts via original_dept.
        const deptLetters = emailDepartment ? emailDepartment.toLowerCase().replace(/[^a-z]/g, '') : null;
        const res = await p.query(
          `SELECT i.key, i.summary FROM issues i JOIN spaces s ON i."spaceId" = s.id
           WHERE s.key = $1 AND LOWER(i.summary) LIKE $2
             AND i."createdAt" > NOW() - INTERVAL '60 days'
             AND ($3::text IS NULL
                  OR LOWER(REGEXP_REPLACE(COALESCE(i.current_department, ''), '[^a-zA-Z]', '', 'g')) IN ($3, REGEXP_REPLACE($3, 'team$', ''))
                  OR LOWER(REGEXP_REPLACE(COALESCE(i.original_dept, ''), '[^a-zA-Z]', '', 'g')) IN ($3, REGEXP_REPLACE($3, 'team$', '')))
           ORDER BY i."createdAt" ASC LIMIT 50`,
          [sk, likeArg, deptLetters]
        );
        const match = res.rows.find((r: any) => normalizeSubject(r.summary) === baseSubject);
        if (match) {
          existingTicketKey = match.key;
          console.log(`[EmailWebhook] Subject match: "${baseSubject}" → ${existingTicketKey}`);
        }
      } catch { /* non-critical */ }
    }
  }

  // 3e. Loose fallback: normalized-subject + same-sender match within a
  // recent window. 3d above only catches a literal "Re:" prefix with an
  // EXACT (case-insensitive) match against the stored summary -- it misses
  // "Fw:"/"Fwd:"-only subjects, subjects with no prefix at all (forwarded by
  // retyping instead of using the mail client's Forward button), and any
  // case where the thread's headers got dropped along the way. Confirmed for
  // real via a 60-day audit: dozens of Pre-Sales-Team duplicate-ticket pairs
  // were delayed replies/forwards (hours to days apart, not a race) that
  // fell through every other check here and created a brand new ticket
  // instead of landing as a comment on the original. Scoped to the same
  // sender + same space + last 90 days to avoid merging two unrelated
  // tickets that coincidentally share a subject.
  if (!existingTicketKey && fromEmail) {
    const normSubject = normalizeSubject(subject);
    if (normSubject) {
      try {
        const { pgPool: p } = await import('@/lib/pg-pool');
        const res = await p.query(
          `SELECT i.key, i.summary FROM issues i
           JOIN spaces s ON i."spaceId" = s.id
           LEFT JOIN users r ON r.id = i."reporterId"
           WHERE s.key = $1 AND LOWER(r.email) = LOWER($2)
             AND i."createdAt" > NOW() - INTERVAL '90 days'
           ORDER BY i."createdAt" DESC LIMIT 50`,
          [sk, fromEmail]
        );
        const match = res.rows.find((r) => normalizeSubject(r.summary) === normSubject);
        if (match) {
          existingTicketKey = match.key;
          console.log(`[EmailWebhook] Normalized-subject + same-sender match: "${normSubject}" → ${existingTicketKey}`);
        }
      } catch { /* non-critical */ }
    }
  }

  // Verify the ticket actually exists. extractTicketKey (3a) pulls whatever
  // bracketed key is literally in the subject/headers -- for an inbound
  // reply that's the customer-facing cf_key (e.g. "CF-20171", what every
  // notification email and the UI actually show), not the internal `key`
  // column (e.g. "L2B-20171"). A lookup by `key` alone always misses a
  // cf_key match, silently falls through to "no existing ticket," and
  // creates a brand new duplicate instead of threading the reply as a
  // comment. Confirmed for real: an out-of-office auto-responder replying
  // to our own "ticket created" notification (subject still carrying the
  // original "[CF-XXXXX]") produced junk tickets literally titled
  // "Automatic reply: [CF-20171] ...". Match on either column and, on a
  // cf_key hit, resolve existingTicketKey to the real internal key -- every
  // other use of this variable below (comment target, notifications, URLs)
  // expects the internal key, not the display one.
  if (existingTicketKey) {
    const existing = await db.issue.findFirst({
      where: { OR: [{ key: existingTicketKey }, { cf_key: existingTicketKey }] },
      select: { key: true },
    });
    existingTicketKey = existing?.key ?? null;
  }
  // Remember this reply's own ids (and the thread's conversation id) under
  // the ticket, so a later reply to THIS message also finds it.
  if (existingTicketKey) {
    await addToThreadIndex([conversationId ? `conv:${conversationId}` : '', messageId], existingTicketKey);
  }

  const outboundMsgId = `<msg_${rid()}.${Date.now()}@cloudfuze.com>`;

  // ── 4a. REPLY: add comment to existing ticket ─────────────────────────────
  if (existingTicketKey) {
    // Same messageId dedup guard as the new-ticket path below (processedIds
    // in-memory set + persistent processed_emails table) -- this branch
    // used to return early with no dedup check at all, so the SAME reply
    // (identical RFC Message-ID) created a SEPARATE duplicate comment every
    // time a DIFFERENT mailbox independently received a copy of it -- e.g.
    // a Distribution List forwarding the same reply to several real
    // people's own mailboxes, each one already connected to this app.
    // Confirmed for real: one reply produced 6 duplicate comments on the
    // same ticket. Checked/marked processed BEFORE creating the comment
    // (not after, unlike the new-ticket path) so a mailbox that's a few
    // seconds behind another one polling the exact same message can't
    // slip past the in-memory check before the first one finishes.
    if (messageId) {
      const mid = messageId.trim();
      const processedIds: Set<string> = (globalThis as any).__processedMsgIds || new Set();
      if (processedIds.has(mid)) {
        console.log(`[EmailWebhook] Reply already processed (messageId ${mid}), skipping duplicate comment`);
        return NextResponse.json({ ok: true, action: 'duplicate' });
      }
      try {
        const { pgPool: pool } = await import('@/lib/pg-pool');
        const dup = await pool.query(`SELECT message_id FROM processed_emails WHERE message_id = $1 LIMIT 1`, [mid]);
        if (dup.rows[0]) {
          processedIds.add(mid);
          (globalThis as any).__processedMsgIds = processedIds;
          console.log(`[EmailWebhook] Reply already processed (messageId ${mid} in processed_emails), skipping duplicate comment`);
          return NextResponse.json({ ok: true, action: 'duplicate' });
        }
        processedIds.add(mid);
        (globalThis as any).__processedMsgIds = processedIds;
        await pool.query(`INSERT INTO processed_emails (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING`, [mid]);
      } catch { /* non-critical -- falls through to in-memory-only guard */
        processedIds.add(mid);
        (globalThis as any).__processedMsgIds = processedIds;
      }
    }

    // Find author
    const author = await db.user.findFirst({
      where: { email: { equals: fromEmail, mode: 'insensitive' } },
      select: { id: true },
    });

    const existingIssue = await db.issue.findUnique({ where: { key: existingTicketKey }, select: { id: true } });
    if (existingIssue) {
      // For reply comments: extract plain text → run text-based quote stripper
      // (more reliable than HTML parsing — Outlook's reply HTML structure varies,
      // but the plain-text From:/Sent:/To:/Subject: block is always consistent)
      // Signature blocks (name/title/phone/email/site/address) commonly use
      // an icon font for the little phone/mail/globe/pin glyphs next to
      // each line -- those glyphs are mapped to Unicode Private-Use-Area
      // codepoints (U+E000-U+F8FF), meaningless without the icon font
      // loaded. Stripping HTML tags above removes the <img>/styling but
      // leaves these PUA codepoints behind as garbled characters, and the
      // signature's own text (name, title, phone, email, address) survives
      // right along with them since it's real text, not markup. A normal
      // typed reply essentially never contains a PUA codepoint, so the
      // first one found is a reliable "the signature starts here" marker —
      // cut the body there instead of only stripping quoted/forwarded
      // content. Confirmed for real: a reply's comment showed "Sending
      // reply testing for comment <PUA glyphs> Bhanu Prakash Software
      // Engineer Trainee +91 ... www.cloudfuze.com <address>" in full.
      const stripSignature = (t: string): string => {
        const wideIdx = t.search(/[^\x00-\x7F\u00A0-\u024F\u2000-\u206F]/);
        const addrIdx = t.search(/centerview\s+dr/i);
        const phoneIdx = t.search(/\+\d{1,3}[\s-]?\d{6,}/);
        const ownEmailIdx = fromEmail ? t.toLowerCase().indexOf(fromEmail.toLowerCase()) : -1;
        const webIdx = t.search(/www\.[a-z0-9-]+\.[a-z]{2,3}/i);
        const candidates = [wideIdx, addrIdx, phoneIdx, ownEmailIdx, webIdx].filter(function (i) { return i >= 0; });
        if (!candidates.length) return t;
        const cut = Math.min.apply(Math, candidates);
        console.log("[EmailWebhook] Signature stripped at index " + cut + " (wide=" + wideIdx + ", addr=" + addrIdx + ", phone=" + phoneIdx + ", email=" + ownEmailIdx + ", web=" + webIdx + ")");
        return t.slice(0, cut).trim();
      };

      let cleanBody: string;
      const isHtml = /<[a-zA-Z]/.test(body);
      console.log(`[EmailWebhook] Reply body isHtml=${isHtml}, first 80 chars: ${JSON.stringify(body.slice(0, 80))}`);
      if (isHtml) {
        const plainText = body
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
          // Numeric HTML entities (decimal &#NNNN; and hex &#xHHHH;) were
          // never decoded by the named-entity replacements above, so an
          // icon-font glyph encoded this way (Outlook signature generators
          // commonly do this instead of embedding the raw character)
          // survived as literal entity text -- e.g. "&#57619;" instead of
          // the actual character it represents (U+E113, squarely inside
          // the PUA range stripSignature's own wide-character check looks
          // for), which meant that check could never match it. Confirmed
          // for real via [SigDebug] logging: the untouched reply body
          // contained literal "&#57619;&#57619;&#57619;&#57619;" text.
          .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
          .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/\s{2,}/g, ' ').replace(/ \n/g, '\n').replace(/\n /g, '\n')
          .trim();
        const stripped = stripSignature(stripQuotedContent(plainText));
        cleanBody = stripped.split(/\n\n+/)
          .map(p => p.trim() ? `<p>${p.trim().replace(/\n/g, '<br/>')}</p>` : '')
          .filter(Boolean).join('') || stripped;
      } else {
        // Same numeric-entity decoding as the HTML branch above -- a
        // "plain text" body from Graph can still carry literal HTML
        // numeric entities if the signature itself is HTML-sourced, even
        // when the overall message doesn't look like HTML overall.
        const decodedBody = body
          .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
          .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        cleanBody = stripSignature(stripQuotedContent(decodedBody));
      }
      // The steps above decode entities like &lt; back into a real "<", so a
      // reply could carry working HTML (e.g. an <img onerror=...>). Clean it
      // with the same rules as comments typed in the app before storing.
      cleanBody = sanitizeRichText(cleanBody);
      if (cleanBody) {
        // Second, content-based dedup layer -- the messageId guard above
        // only catches a true duplicate delivery of the exact same RFC
        // Message-ID. A Distribution List forwarding the same reply to
        // several real people's own mailboxes (each already connected to
        // this app) isn't guaranteed to preserve an identical Message-ID
        // across every recipient's copy, so this also skips if the same
        // author already posted this exact same comment text on this
        // exact same ticket within the last 10 minutes.
        const recentDup = await db.comment.findFirst({
          where: {
            issueId: existingIssue.id,
            body: cleanBody,
            authorId: author?.id ?? null,
            createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) },
          },
          select: { id: true },
        });
        if (recentDup) {
          console.log(`[EmailWebhook] Skipping duplicate comment on ${existingTicketKey} (same author+body within 10 min, likely a DL-fanned-out copy of the same reply)`);
          (globalThis as any).__lastWebhookResult = { ok: true };
          return NextResponse.json({ ok: true, action: 'duplicate' });
        }
        await db.comment.create({
          data: {
            id: rid(),
            body: cleanBody,
            issueId: existingIssue.id,
            authorId: author?.id ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
      }
    }

    console.log(`[EmailWebhook] Reply → comment added to ${existingTicketKey}`);
    (globalThis as any).__lastWebhookResult = { ok: true };
    return NextResponse.json({ ok: true, action: 'commented', issueKey: existingTicketKey });
  }

  // ── 4b. NEW TICKET: create in PostgreSQL ──────────────────────────────────
  // Guard: atomically claim this exact messageId before creating anything.
  // The old guard here only ever did a plain SELECT against processed_emails
  // and deferred the one atomic INSERT...ON CONFLICT until after the ticket
  // was already created (see below) -- leaving a multi-second check-then-act
  // race window in which two near-simultaneous deliveries of the SAME email
  // both pass the SELECT and each create their own ticket. Confirmed for
  // real: 80 duplicate-ticket pairs out of 314 Pre-Sales-Team email threads
  // over 60 days, each pair created 1-30+ seconds apart. Claiming the row
  // here, atomically, closes that window -- only the request that actually
  // inserts the row proceeds to create a ticket.
  let claimedMid: string | null = null;
  if (messageId) {
    const mid = messageId.trim();
    // Check in-memory processedIds first (fastest)
    const processedIds: Set<string> = (globalThis as any).__processedMsgIds || new Set();
    if (processedIds.has(mid)) {
      console.log(`[EmailWebhook] Already processed messageId ${mid}, skipping`);
      return NextResponse.json({ ok: true, action: 'duplicate' });
    }
    try {
      const { pgPool: pool } = await import('@/lib/pg-pool');
      const claim = await pool.query(
        `INSERT INTO processed_emails (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING RETURNING message_id`,
        [mid]
      );
      if (!claim.rows[0]) {
        processedIds.add(mid);
        (globalThis as any).__processedMsgIds = processedIds;
        console.log(`[EmailWebhook] Duplicate messageId ${mid} found in processed_emails table, skipping`);
        return NextResponse.json({ ok: true, action: 'duplicate' });
      }
      // We claimed it -- we're the only request creating a ticket for this
      // message. If ticket creation fails below, the catch block undoes this
      // claim so a legitimate retry of a genuinely failed send isn't silently
      // blocked forever.
      claimedMid = mid;
      processedIds.add(mid);
      (globalThis as any).__processedMsgIds = processedIds;
    } catch { /* non-critical -- DB unreachable; fall through and create, same fail-open behavior as before */ }
  }

  let issueKey = '';
  try {

  // space.statuses[0] used to be grabbed directly -- an arbitrary
  // first-in-whatever-order-Postgres-returns pick (every row's own "order"
  // column is meaningless, all 0), never guaranteed to actually be "Open".
  // Same bug class already fixed for manual ticket creation (see jira-pg-api.ts's
  // "Final fallback" comment, CF-32995/CF-33015) -- never ported to this,
  // the email-creation path. Confirmed for real: a Pre-Sales-Team ticket
  // created from an incoming email landed on "Waiting for L3" instead of
  // "Open". Same name-then-category preference order as that fix.
  const openStatus = space.statuses.find((s) => s.name.toLowerCase() === 'open')
    || space.statuses.find((s) => s.name.toLowerCase() === 'to do')
    || space.statuses.find((s) => s.name.toLowerCase() === 'todo')
    || space.statuses.find((s) => s.category === 'todo')
    || space.statuses[0];

  // Resolve reporter by email — if not found, auto-create a guest user from sender info
  let reporter = await db.user.findFirst({
    where: { email: { equals: fromEmail, mode: 'insensitive' } },
    select: { id: true, firstName: true, lastName: true, email: true },
  });

  if (!reporter && fromEmail && fromEmail !== 'unknown@sender.com') {
    // Parse display name: "QA Agent" → firstName="QA", lastName="Agent"
    const nameParts = fromDisplayName
      ? fromDisplayName.split(/\s+/)
      : fromEmail.split('@')[0].split(/[._-]/);
    const firstName = nameParts[0] || fromEmail.split('@')[0];
    const lastName  = nameParts.slice(1).join(' ') || '';

    try {
      const newUser = await db.user.create({
        data: {
          id: `guest_${fromEmail.replace(/[^a-zA-Z0-9]/g, '_')}`,
          email: fromEmail.toLowerCase(),
          firstName,
          lastName,
          displayName: fromDisplayName || fromEmail,
          role: 'agent',
          password: '',
          isActive: true,
        },
        select: { id: true, firstName: true, lastName: true, email: true },
      });
      reporter = newUser;
      console.log(`[EmailReceive] Auto-created guest user for ${fromEmail}`);
    } catch {
      // User might have been created concurrently — try fetching again
      reporter = await db.user.findFirst({
        where: { email: { equals: fromEmail, mode: 'insensitive' } },
        select: { id: true, firstName: true, lastName: true, email: true },
      });
    }
  }

  // Compute next issue number — query by spaceId so we pick up ALL existing
  // tickets even if they use a different key prefix (e.g. PSM- vs PSMBOARD-)
  const allNums = await db.issue.findMany({
    where: { spaceId: space.id },
    select: { key: true },
  });
  const maxNum = allNums.reduce((max, i) => {
    const n = parseInt(i.key.split('-').pop() || '0', 10);
    return n > max ? n : max;
  }, 0);

  // Detect existing key prefix from tickets already in this space
  // e.g. if tickets are "SOPS-1", "SOPS-2" use "SOPS", not "SOPSBOARD"
  let keyPrefix = sk;
  if (allNums.length > 0) {
    // Find the most commonly used prefix among existing tickets
    const prefixCounts: Record<string, number> = {};
    for (const i of allNums) {
      const p = i.key.split('-').slice(0, -1).join('-');
      if (p) prefixCounts[p] = (prefixCounts[p] || 0) + 1;
    }
    const dominant = Object.entries(prefixCounts).sort((a, b) => b[1] - a[1])[0];
    if (dominant) keyPrefix = dominant[0];
  }

  issueKey = `${keyPrefix}-${maxNum + 1}`;

  // Clean body — sanitize HTML, strip Outlook reading-pane junk, Jira notification
  // leakage, and forwarded/quoted content so only the sender's own words are stored.
  // cleanMimeBody's own HTML filter is regex-based and can be bypassed, and
  // its raw-MIME path does no HTML filtering at all, so finish with the same
  // sanitizer the app uses for descriptions typed in the editor.
  const cleanBody = sanitizeRichText(cleanMimeBody(body));

  // RR-assign to the queue department linked to this email address
  let rrAssigneeId: string | null = null;
  try {
    const { getNextAgent, getDefaultDepartment } = await import('@/lib/rr-service');
    const dept = emailDepartment || await getDefaultDepartment(space.id);
    if (dept) {
      const agent = await getNextAgent(space.id, dept);
      if (agent) rrAssigneeId = agent.userId;
      if (!emailDepartment) emailDepartment = dept;
    }
  } catch { /* non-critical */ }

  // Pre-Sales-Team: pick the category (work type) from the email itself, so
  // the right SLA hours apply from the start. Unmatched stays 'task' -- no
  // Pre-Sales clock until someone sets the category on the ticket.
  const isPresalesEmail = isPresalesDept(emailDepartment);
  const detectedPresalesType = isPresalesEmail ? detectPresalesWorkType(subject, cleanBody) : null;

  const issue = await db.issue.create({
    data: {
      id: rid(),
      key: issueKey,
      summary: subject,
      description: cleanBody || null,
      type: detectedPresalesType || 'task',
      priority: 'medium',
      spaceId: space.id,
      statusId: openStatus?.id ?? null,
      reporterId: reporter?.id ?? null,
      assigneeId: rrAssigneeId,
      customerName: senderDomain,
      clientName: senderDomain,
      labels: [],
    },
    include: { status: true, space: { select: { key: true, name: true } } },
  });

  // Set current_department via raw SQL (field not in Prisma schema)
  if (emailDepartment) {
    try {
      const { pgPool: p2 } = await import('@/lib/pg-pool');
      await p2.query(`UPDATE issues SET current_department = $1, original_dept = COALESCE(original_dept, $1) WHERE key = $2`, [emailDepartment, issue.key]);
    } catch { /* non-critical */ }
  }

  // Assign the user-facing CF-prefixed display key -- every issue is shown
  // to users ONLY by this key everywhere else in the app (the internal
  // `key` column above, e.g. L2B-30058, is a backend implementation
  // detail). This path creates issues directly via db.issue.create,
  // bypassing the main POST /issues handler entirely, which is the only
  // other place that assigns one -- confirmed for real: an email-created
  // ticket (an inbound "Automatic reply" auto-import) had cf_key left
  // completely empty, so it showed its raw internal key in the UI instead
  // of a normal CF-XXXXX one, unlike every other ticket in the app.
  try {
    const { nextCfKey } = await import('@/lib/jira-pg-api');
    const { pgPool: p3 } = await import('@/lib/pg-pool');
    const cfKey = await nextCfKey();
    await p3.query(`UPDATE issues SET cf_key = $1 WHERE id = $2`, [cfKey, issue.id]);
    (issue as any).cf_key = cfKey;
  } catch { /* non-critical */ }

  // After cf_key, so the team email shows the CF-number people actually use.
  if (isPresalesEmail && emailDepartment) {
    try {
      const { setupNewPresalesTicket } = await import('@/lib/jira-pg-api');
      await setupNewPresalesTicket(issue.id, emailDepartment);
    } catch (e: any) { console.error('[Presales email setup]', issue.key, e?.message || e); }
  }

  // History: record issue creation -- this path (POST /api/email/receive)
  // creates issues directly via db.issue.create, bypassing the main
  // POST /issues handler entirely, which is the only place that normally
  // logs a 'created' row. Without this, an email-created ticket had ZERO
  // issue_history rows for its entire life unless/until someone changed
  // its status or assignee through the normal ticket detail page -- and
  // even then, only that one later change would show up, with nothing
  // recording when the ticket actually started or who/what created it.
  // Matches the exact 'created' pattern jira-pg-api.ts's POST /issues uses.
  try {
    await (db as any).issueHistory.create({
      data: {
        id: rid(),
        issueId: issue.id,
        field: 'created',
        oldValue: null,
        newValue: reporter
          ? `Issue created from an email by ${(`${reporter.firstName ?? ''} ${reporter.lastName ?? ''}`.trim()) || reporter.email}`
          : 'Issue created from an incoming email',
        authorName: reporter ? ((`${reporter.firstName ?? ''} ${reporter.lastName ?? ''}`.trim()) || reporter.email) : 'System',
        authorEmail: reporter?.email ?? null,
        createdAt: new Date(),
      },
    });
  } catch { /* non-critical */ }

  // If no assignee was found via RR, alert leads + shift leads
  if (!rrAssigneeId) {
    try {
      const { getNextAgent: _, getDefaultDepartment: __, ...rrMod } = await import('@/lib/rr-service');
      const { getRrConfig } = rrMod as any;
      const { notifyUnassignedTicket } = await import('@/lib/notification-service');
      const { PrismaClient } = await import('@prisma/client');
      const prisma = new PrismaClient();
      // Find leads + shift leads for this space
      const leads = await prisma.spaceMember.findMany({
        where: { spaceId: space.id, role: { in: ['lead', 'shift_lead'] } },
        include: { user: { select: { email: true } } },
      });
      const leadEmails = leads.map((l: any) => l.user?.email).filter(Boolean) as string[];
      await prisma.$disconnect();
      if (leadEmails.length) {
        notifyUnassignedTicket({
          issueKey,
          issueSummary: subject,
          spaceKey: spaceKey,
          spaceName: space.name,
          department: emailDepartment,
          reporter: reporter ? { email: reporter.email, firstName: reporter.firstName ?? '', lastName: reporter.lastName ?? '' } : null,
          leadEmails,
        }).catch(() => {});
      }
    } catch { /* non-critical */ }
  }

  // Thread index: every later reply in this conversation lands on this ticket.
  await addToThreadIndex([conversationId ? `conv:${conversationId}` : '', messageId], issueKey);

  // Store original messageId for thread linking + mark as processed permanently
  if (messageId) {
    const mid = messageId.trim();
    globalThis.__emailMsgIndex!.set(mid, issueKey);
    // Add to in-memory processedIds so same-session re-deliveries are skipped instantly
    const processedIds: Set<string> = (globalThis as any).__processedMsgIds || new Set();
    processedIds.add(mid);
    (globalThis as any).__processedMsgIds = processedIds;
    try {
      const { pgPool: pool } = await import('@/lib/pg-pool');
      await pool.query(`ALTER TABLE issues ADD COLUMN IF NOT EXISTS emailthreadid TEXT`).catch(() => {});
      // Save to issues table for thread detection
      await pool.query(`UPDATE issues SET emailthreadid = $1 WHERE key = $2`, [mid, issueKey]);
      // Save to persistent processed_emails table — survives ticket deletion & server restarts
      await pool.query(
        `INSERT INTO processed_emails (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING`,
        [mid]
      );
    } catch { /* non-critical */ }
  }

  // Update space issue count
  await db.space.update({ where: { id: space.id }, data: { issueCount: { increment: 1 } } });

  } catch (err) {
    // Ticket creation failed after we'd already claimed this messageId above --
    // undo the claim so the sender's legitimate retry isn't silently dropped
    // forever (it would otherwise look like "already processed" next time).
    if (claimedMid) {
      try {
        const { pgPool: pool } = await import('@/lib/pg-pool');
        await pool.query(`DELETE FROM processed_emails WHERE message_id = $1`, [claimedMid]);
        (globalThis as any).__processedMsgIds?.delete(claimedMid);
      } catch { /* non-critical */ }
    }
    throw err;
  }

  console.log(`[EmailWebhook] Created ${issueKey} in space ${sk} from ${fromEmail} (msgId: ${messageId || 'none'})`);

  // ── 5. Send auto-reply via Microsoft Graph API (no SMTP needed) ──────────
  // Not for a team distribution list: it has no mailbox to send from, and
  // nobody asked for customer acknowledgements on it.
  if (!isListAlias) sendGraphAutoReply({
    toAddress, fromEmail: from, subject, issueKey, sk,
    messageId: messageId || undefined,
  }).catch(err => console.error('[EmailWebhook] Auto-reply error:', err));

  (globalThis as any).__lastWebhookResult = { ok: true };
  return NextResponse.json({
    ok: true, action: 'created', issueKey,
    issueUrl: `/spaces/${sk}/issues/${issueKey}`,
    message: `Issue ${issueKey} created from email.`,
  });
}

// GET — health check
export async function GET() {
  return NextResponse.json({ ok: true, service: 'CloudFuze Email Webhook', version: '3.0' });
}
