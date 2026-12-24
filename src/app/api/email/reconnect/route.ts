/**
 * POST /api/email/reconnect
 * Reads all stored OAuth tokens and restarts IMAP pollers for any email
 * that has a token but no active poller. Called automatically on page load.
 */
import { NextRequest, NextResponse } from 'next/server';
import { internalWebhookHeaders } from '@/lib/internal-job-secret';
import { isInternalCall, requireUser } from '@/lib/admin-auth';
import { getAllOAuthEmails, getValidAccessToken, getOAuthTokens, reloadTokensFromDisk } from '@/lib/oauth-service';
import { startImapPoller, isPollerActiveForEmail } from '@/lib/email-service';
import { registerEmailAddress } from '@/lib/jira-dev-mock';

export const runtime = 'nodejs';

// Logged-in users (the app calls this from every browser, at most every 30
// minutes) or the server itself. It used to need no login at all.
async function denyUnlessUser(req: NextRequest): Promise<NextResponse | null> {
  if (isInternalCall(req)) return null;
  const auth = await requireUser(req);
  return auth.ok ? null : NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
}

export async function POST(req: NextRequest) {
  const denied = await denyUnlessUser(req);
  if (denied) return denied;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:8080';
  const webhookUrl = `${appUrl}/api/email/receive`;

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const spaceKeyHint = String(body.spaceKey || '').toUpperCase();

  // Sync in-memory token store from disk (picks up spaceKey and other updates)
  reloadTokensFromDisk();

  // Ensure persistent processed_emails table exists and pre-load all processed
  // message IDs -- ONCE per server process. This route is called from every
  // browser session's first page load, and it used to re-read the whole of
  // processed_emails (one row per email ever received, growing every day:
  // ~850k rows / 300+ MB) plus a full scan of issues on every one of those
  // calls -- about 100 GB a day out of Postgres, and getting worse daily.
  // Once loaded, the in-memory set is kept current by the pollers and the
  // webhook themselves, and the webhook's INSERT ... ON CONFLICT check on
  // processed_emails stays the real duplicate guard either way.
  if (!(globalThis as any).__processedMsgIdsLoaded) try {
    (globalThis as any).__processedMsgIdsLoaded = true;
    const { pgPool: pool } = await import('@/lib/pg-pool');

    // Create the table if it doesn't exist (survives ticket deletions)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS processed_emails (
        message_id TEXT PRIMARY KEY,
        processed_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // Also backfill any existing emailthreadids not yet in the table
    await pool.query(`
      INSERT INTO processed_emails (message_id)
      SELECT "emailthreadid" FROM issues WHERE "emailthreadid" IS NOT NULL
      ON CONFLICT (message_id) DO NOTHING
    `);

    // Load ALL processed message IDs from the dedicated table
    // Only recent ids matter: pollers read just the last 3 days of mail.
    // The whole table is 1.25M+ rows and was read in full here.
    const res = await pool.query(`SELECT message_id FROM processed_emails WHERE processed_at > NOW() - INTERVAL '7 days'`);

    // MERGE the DB contents into the existing in-memory set — never replace
    // it outright. This used to build a brand-new Set from just the DB rows
    // and swap it in wholesale, on the theory that anything missing from the
    // DB had failed and deserved "a fresh retry." That was true when only
    // successful ticket-creations were ever persisted. Now that permanent
    // failures (e.g. "no space found for this address") are also persisted
    // immediately when the webhook returns them, replacing the whole set on
    // every reconnect call (fired automatically on page load, at most once
    // per browser session per 10 minutes — but that adds up fast across a
    // whole team's simultaneous sessions) could race a just-written DB
    // insert and silently un-mark it, making it eligible for retry again.
    // Merging only ever adds — it can't undo an in-memory mark that hasn't
    // reached the DB yet for any reason.
    const processedIds: Set<string> = (globalThis as any).__processedMsgIds || new Set();
    res.rows.forEach((r: any) => { if (r.message_id) processedIds.add(r.message_id); });
    (globalThis as any).__processedMsgIds = processedIds;
    (globalThis as any).__processedMsgIdsLoaded = true;
    console.log(`[Reconnect] Merged ${res.rows.length} processed message IDs from DB (now tracking ${processedIds.size} total)`);
  } catch (e) {
    (globalThis as any).__processedMsgIdsLoaded = false; // let the next call try again
    console.error('[Reconnect] Failed to pre-load processed IDs:', e);
  }

  const emails = getAllOAuthEmails();
  const started: string[] = [];

  // Process mailboxes in bounded-concurrency batches instead of one at a
  // time. getValidAccessToken() below does a real network round trip to
  // Microsoft's OAuth endpoint whenever a token needs refreshing — several
  // accounts are permanently stuck in a consent-required failure state, so
  // they retry that full round trip on every single call. Awaiting 35+ of
  // these sequentially could take tens of seconds, all while this request
  // (fired automatically on every page's first load per session, see
  // RootLayoutClient) holds open DB connections that compete with whatever
  // page the user actually just loaded (e.g. the Filters page's own query).
  const RECONNECT_CONCURRENCY = 6;
  async function processInBatches<T>(items: T[], worker: (item: T) => Promise<void>) {
    for (let i = 0; i < items.length; i += RECONNECT_CONCURRENCY) {
      await Promise.all(items.slice(i, i + RECONNECT_CONCURRENCY).map(worker));
    }
  }

  await processInBatches(emails, async (email) => {
    const tokens = getOAuthTokens(email);
    if (!tokens) return;

    // Determine spaceKey: hint → stored in token → derive from email prefix
    const prefix = email.split('@')[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
    const spaceKey = spaceKeyHint || tokens.spaceKey || prefix;

    // Always re-register the email address directly in the mock store (no auth needed)
    registerEmailAddress(email, spaceKey, { autoReply: true });

    // Skip if already running with the correct spaceKey
    if (isPollerActiveForEmail(email)) {
      console.log(`[Reconnect] Poller already active for ${email} → space ${spaceKey}`);
      return;
    }

    try {
      const accessToken = await getValidAccessToken(email);
      if (!accessToken) return;

      startImapPoller(
        {
          imap: {
            host: tokens.provider === 'google' ? 'imap.gmail.com' : 'outlook.office365.com',
            port: 993,
            secure: true,
            user: email,
            password: '',
            oauthAccessToken:  accessToken,
            oauthRefreshToken: tokens.refreshToken,
            oauthProvider:     tokens.provider,
          },
          smtp: {
            host: tokens.provider === 'google' ? 'smtp.gmail.com' : 'smtp.office365.com',
            port: tokens.provider === 'google' ? 587 : 587,
            secure: false,
            user: email,
            password: '',
            oauthAccessToken: accessToken,
          },
          spaceKey,
          address: email,
          autoReply: true,
          autoReplyText: 'Thank you for contacting us. We have received your request and will get back to you shortly.',
          webhookUrl,
        },
        async (parsedEmail) => {
          await fetch(webhookUrl, {
            method: 'POST',
            headers: internalWebhookHeaders(),
            body: JSON.stringify({
              from: parsedEmail.from, to: parsedEmail.to, cc: parsedEmail.cc,
              subject: parsedEmail.subject, body: parsedEmail.body,
              messageId: parsedEmail.messageId, inReplyTo: parsedEmail.inReplyTo,
              references: parsedEmail.references, attachments: parsedEmail.attachments,
              conversationId: parsedEmail.conversationId,
            }),
          }).catch(() => {});
        }
      );

      started.push(email);
      console.log(`[Reconnect] Started poller for ${email} → space ${spaceKey}`);
    } catch (err) {
      console.error(`[Reconnect] Failed for ${email}:`, err);
    }
  });

  // ── Load ALL boards' email configs from DB and restart any missing pollers ──
  try {
    const { pgPool: pool2 } = await import('@/lib/pg-pool');

    // Ensure table exists (in case it was never created yet)
    await pool2.query(`
      CREATE TABLE IF NOT EXISTS email_configs (
        id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        space_key       TEXT NOT NULL,
        address         TEXT NOT NULL,
        imap_host       TEXT NOT NULL DEFAULT 'outlook.office365.com',
        imap_port       INT  NOT NULL DEFAULT 993,
        smtp_host       TEXT NOT NULL DEFAULT 'smtp.office365.com',
        smtp_port       INT  NOT NULL DEFAULT 587,
        password_enc    TEXT,
        auto_reply      BOOLEAN DEFAULT true,
        auto_reply_text TEXT DEFAULT 'Thank you for contacting us. We have received your request and will get back to you shortly.',
        created_at      TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(space_key, address)
      )
    `);
    await pool2.query(`ALTER TABLE email_configs ADD COLUMN IF NOT EXISTS auth_mode TEXT DEFAULT 'password'`);

    const dbResult = await pool2.query('SELECT * FROM email_configs ORDER BY created_at');

    // Same bounded-concurrency treatment as the loop above — each row can
    // also trigger a real OAuth token refresh network call.
    await processInBatches(dbResult.rows, async (row: any) => {
      const emailAddr: string = row.address;

      // Skip if already running
      if (isPollerActiveForEmail(emailAddr)) {
        console.log(`[Reconnect] DB poller already active for ${emailAddr} → space ${row.space_key}`);
        return;
      }

      const isAppOnly = row.auth_mode === 'app_only';

      // Try to get OAuth token first
      let accessToken: string | undefined;
      let oauthProvider: string | undefined;
      let refreshToken: string | undefined;
      if (!isAppOnly) {
        try {
          const { getValidAccessToken: gvat, getOAuthTokens: got } = await import('@/lib/oauth-service');
          const stored = got(emailAddr);
          if (stored) {
            accessToken   = await gvat(emailAddr) ?? stored.accessToken ?? undefined;
            oauthProvider = stored.provider;
            refreshToken  = stored.refreshToken;
          }
        } catch {}
      }

      const hasPassword = !!(row.password_enc);
      // app_only configs have no per-mailbox token or password at all — that's
      // the point — so they skip this gate entirely and rely on the shared
      // tenant-wide token fetched fresh on every poll.
      if (!isAppOnly && !accessToken && !hasPassword) {
        console.log(`[Reconnect] No credentials for ${emailAddr} — skipping`);
        return;
      }

      const isOAuth = !!accessToken;

      // Re-register in mock store
      registerEmailAddress(emailAddr, row.space_key, { autoReply: row.auto_reply });

      startImapPoller(
        {
          imap: {
            host:              row.imap_host,
            port:              row.imap_port,
            secure:            true,
            user:              emailAddr,
            password:          (isOAuth || isAppOnly) ? '' : (row.password_enc || ''),
            oauthAccessToken:  accessToken,
            oauthRefreshToken: refreshToken,
            oauthProvider:     oauthProvider as any,
            appOnly:           isAppOnly || undefined,
          },
          smtp: {
            host:             row.smtp_host,
            port:             row.smtp_port,
            secure:           false,
            user:             emailAddr,
            password:         (isOAuth || isAppOnly) ? '' : (row.password_enc || ''),
            oauthAccessToken: accessToken,
            appOnly:          isAppOnly || undefined,
          },
          spaceKey:      row.space_key,
          address:       emailAddr,
          autoReply:     row.auto_reply,
          autoReplyText: row.auto_reply_text,
          webhookUrl,
        },
        async (parsedEmail) => {
          await fetch(webhookUrl, {
            method:  'POST',
            headers: internalWebhookHeaders(),
            body: JSON.stringify({
              from: parsedEmail.from, to: parsedEmail.to, cc: parsedEmail.cc,
              subject: parsedEmail.subject, body: parsedEmail.body,
              messageId: parsedEmail.messageId, inReplyTo: parsedEmail.inReplyTo,
              references: parsedEmail.references, attachments: parsedEmail.attachments,
              conversationId: parsedEmail.conversationId,
            }),
          }).catch(() => {});
        }
      );

      started.push(emailAddr);
      console.log(`[Reconnect] ✅ Started DB-configured poller for ${emailAddr} → space ${row.space_key}`);
    });
  } catch (e) {
    console.error('[Reconnect] Failed to load DB email configs:', e);
  }

  return NextResponse.json({ ok: true, started, total: emails.length });
}

export async function GET(req: NextRequest) {
  const denied = await denyUnlessUser(req);
  if (denied) return denied;
  const emails = getAllOAuthEmails();
  return NextResponse.json({ oauthEmails: emails });
}
