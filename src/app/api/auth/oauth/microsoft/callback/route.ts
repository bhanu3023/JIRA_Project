/**
 * GET /api/auth/oauth/microsoft/callback
 * Microsoft redirects here after the user picks an account.
 *
 * Two modes (determined by state.mode):
 *   "login"  — authenticate the user, set JWT, redirect to dashboard
 *   "email"  — connect email/IMAP for a space (original behaviour)
 */
import { NextRequest, NextResponse } from 'next/server';
import { internalWebhookHeaders } from '@/lib/internal-job-secret';
import { exchangeMicrosoftCode, storeOAuthTokens } from '@/lib/oauth-service';
import { db } from '@/lib/db';
import { readOAuthState, clearOAuthNonce, safeReturnPath } from '@/lib/oauth-state';

export const runtime = 'nodejs';

function makeToken(userId: string, extra?: { email?: string; firstName?: string; lastName?: string; avatarUrl?: string }): { token: string; ttlSeconds: number } {
  const jwt    = require('jsonwebtoken');
  const crypto = require('crypto');
  // No hardcoded fallback -- see the matching JWT_SECRET check in
  // jira-pg-api.ts for why (that same literal string was sitting in git
  // history, making the "secret" public). Must sign with the exact same
  // secret jira-pg-api.ts's resolveUserId() verifies against.
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET environment variable is required and must not be empty.');
  }
  const SECRET  = process.env.JWT_SECRET;
  const TTL     = 24 * 30; // hours -- keep the session alive for 30 days, matching Jira's behavior of not forcing re-login on every visit
  const payload = { sub: userId, ...extra, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + TTL * 3600 };
  const token   = jwt.sign(payload, SECRET, { algorithm: 'HS256' });
  // persist session (non-blocking)
  const hash    = crypto.createHash('sha256').update(token).digest('hex');
  const exp     = new Date(Date.now() + TTL * 3600 * 1000);
  db.$executeRawUnsafe(
    `INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3) ON CONFLICT (token_hash) DO NOTHING`,
    hash, userId, exp
  ).catch(() => {});
  return { token, ttlSeconds: TTL * 3600 };
}

// Redirects to the client-side bridge page with the session set as an
// httpOnly cookie instead of a ?token= query parameter -- a raw JWT in a
// redirect URL ends up in browser history and often in server/proxy access
// logs (full request URLs, query string included), a worse exposure than
// even localStorage. The cookie can't be read by JavaScript at all, and the
// browser carries it automatically; the bridge page just confirms the
// session via GET /auth/me instead of parsing a token out of the URL.
function redirectWithSession(appUrl: string, next: string, token: string, ttlSeconds: number): NextResponse {
  const res = NextResponse.redirect(`${appUrl}/auth/oauth-callback?next=${encodeURIComponent(next)}`);
  res.cookies.set('jira_session', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: ttlSeconds,
  });
  return res;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const code  = searchParams.get('code');
  const state = searchParams.get('state') || '';
  const error = searchParams.get('error');

  // Always use the configured public URL for redirectUri — must match Azure AD exactly.
  // Never compute from request headers (x-forwarded-host can differ between proxy layers).
  const appUrl       = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://ticketing.fuzepilot.ai').replace(/\/$/, '');
  // For internal server→server fetches use localhost (reachable within Docker network)
  const internalPort = process.env.PORT || '3000';
  const internalBase = `http://localhost:${internalPort}`;

  // Decode state
  let spaceKey   = 'INFRA';
  let returnUrl  = `/spaces/INFRA/settings?tab=email`;
  let mode       = 'email'; // 'login' | 'email'
  let department = '';
  // senderOnly: refresh this account's OAuth token (for outbound Graph
  // sending, see getSenderEmailCandidates in notification-service.ts)
  // WITHOUT also registering/re-registering it as an inbound "Connected
  // email account" for a space. Plain 'email' mode always does both --
  // that's correct the first time an inbox is connected, but reconnecting
  // an account solely because its token expired (e.g. after a password
  // change revoked it) shouldn't re-add it to a space's customer-facing
  // email list every time, especially for an account that was deliberately
  // removed from that list after being connected as a sender only.
  let senderOnly = false;
  // Only a state this server signed, started in this same browser in the
  // last 30 minutes, is accepted (see oauth-state.ts). It used to be
  // unsigned JSON: anyone could forge the return URL or the target space.
  const parsed = readOAuthState(req, state);
  if (!parsed) {
    const msg = encodeURIComponent('Sign-in link expired or invalid. Please try again.');
    return clearOAuthNonce(NextResponse.redirect(`${appUrl}/auth/login?oauth_error=${msg}`));
  }
  spaceKey   = String(parsed.spaceKey || spaceKey);
  returnUrl  = safeReturnPath(parsed.returnUrl, returnUrl);
  mode       = String(parsed.mode || mode);
  department = String(parsed.department || '');
  senderOnly = !!parsed.senderOnly;

  const failUrl = `${appUrl}${mode === 'login' ? '/auth/login' : returnUrl}?oauth_error=${encodeURIComponent(error || 'unknown_error')}`;
  if (error || !code) return NextResponse.redirect(failUrl);

  // redirectUri must match what was registered in Azure AD
  const redirectUri = `${appUrl}/api/auth/oauth/microsoft/callback`;
  console.log(`[OAuthCallback] mode=${mode} redirectUri=${redirectUri}`);
  const result = await exchangeMicrosoftCode(code, redirectUri, mode === 'login' ? 'login' : 'email');
  if (!result) {
    console.error(`[OAuthCallback] exchangeMicrosoftCode returned null for mode=${mode} redirectUri=${redirectUri}`);
    return NextResponse.redirect(`${appUrl}/auth/login?oauth_error=token_exchange_failed&debug_uri=${encodeURIComponent(redirectUri)}`);
  }

  // ── LOGIN MODE: look up user directly in DB, mint JWT locally ─────────────
  if (mode === 'login') {
    const rawEmail = result.email.toLowerCase().trim();
    const crypto = require('crypto');
    const devId = crypto.createHash('sha256').update(rawEmail).digest('hex').slice(0, 24);
    const nameParts = (result.name || rawEmail.split('@')[0]).split(' ');
    // Do NOT include avatarUrl in the JWT — profile photos are 100-200KB base64
    // which makes the JWT enormous and breaks the redirect URL (missing_token error).
    const devTokenExtras = {
      email: rawEmail,
      firstName: nameParts[0] || rawEmail.split('@')[0],
      lastName: nameParts.slice(1).join(' ') || '',
    };

    try {
      let user = await db.user.findUnique({ where: { email: rawEmail } });
      // Was previously a fuzzy fallback here (match any user whose email
      // local-part matched, across any domain) when no exact match was
      // found -- removed for exact-match-only login: that fallback could
      // log a Microsoft account into a DIFFERENT, unrelated user's account
      // purely because the part before "@" happened to coincide.
      // Same gap as /auth/login's password path, same fix: status (raw
      // column) distinguishes a fresh invite that's never logged in yet
      // ('invited') from an account an admin explicitly disabled later
      // ('inactive'). Before this, a deactivated user's Microsoft account
      // alone was enough to log straight back in and silently reactivate
      // themselves here -- no password needed at all. Confirmed via a
      // security audit.
      if (user && !user.isActive) {
        const statusRow = await db.$queryRawUnsafe<{ status: string | null }[]>(
          `SELECT status FROM users WHERE id=$1`, user.id
        ).catch(() => [] as { status: string | null }[]);
        if (statusRow[0]?.status === 'inactive') {
          const msg = encodeURIComponent('This account has been deactivated. Please contact your admin for access.');
          return NextResponse.redirect(`${appUrl}/auth/login?oauth_error=${msg}`);
        }
        // Activate invited user on first Microsoft login + update avatar (both non-blocking)
        db.$executeRawUnsafe(
          `UPDATE users SET "isActive"=true, status='active' WHERE id=$1`,
          user.id
        ).catch(() => {});
        user = { ...user, isActive: true };
      }
      if (user && result.avatarUrl) {
        db.$executeRawUnsafe(`UPDATE users SET "avatarUrl" = $1 WHERE id = $2`, result.avatarUrl, user.id).catch(() => {});
      }
      if (!user && process.env.NODE_ENV === 'development') {
        // DB is up but user not found — still allow login locally with real identity
        const { token, ttlSeconds } = makeToken(devId, devTokenExtras);
        return redirectWithSession(appUrl, returnUrl || '/dashboard', token, ttlSeconds);
      }
      if (!user) {
        const msg = encodeURIComponent(`No account found for ${rawEmail}. Contact your administrator.`);
        return NextResponse.redirect(`${appUrl}/auth/login?oauth_error=${msg}`);
      }
      const { token, ttlSeconds } = makeToken(user.id, devTokenExtras);
      return redirectWithSession(appUrl, returnUrl || '/dashboard', token, ttlSeconds);
    } catch (e: any) {
      console.error('[OAuthCallback] Login error:', e);
      // DB unreachable — fall back to identity-only token in dev
      if (process.env.NODE_ENV === 'development') {
        const { token, ttlSeconds } = makeToken(devId, devTokenExtras);
        return redirectWithSession(appUrl, returnUrl || '/dashboard', token, ttlSeconds);
      }
      return NextResponse.redirect(`${appUrl}/auth/login?oauth_error=server_error`);
    }
  }

  // ── EMAIL MODE: register address + start IMAP poller ─────────────────────
  storeOAuthTokens(result.email, { ...result.tokens, spaceKey });

  if (senderOnly) {
    console.log(`[OAuthCallback] senderOnly reconnect for ${result.email} — token refreshed, not touching Connected email accounts`);
  } else {
    try {
      await fetch(`${internalBase}/api/email-addresses/${spaceKey}`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ address: result.email, requestType: 'Emailed request', isReplyTo: false, autoReply: true }),
      });
    } catch {}

    try {
      const connectRes = await fetch(`${internalBase}/api/email/connect`, {
        method:  'POST',
        headers: internalWebhookHeaders(),
        body:    JSON.stringify({
          email: result.email, oauthAccessToken: result.tokens.accessToken,
          oauthRefreshToken: result.tokens.refreshToken, oauthProvider: 'microsoft',
          imapHost: 'outlook.office365.com', smtpHost: 'smtp.office365.com',
          spaceKey, department: department || undefined, autoReply: true, appUrl: internalBase,
        }),
      });
      const cd = await connectRes.json().catch(() => ({}));
      console.log(`[OAuthCallback] Email connect ${result.email} → ${spaceKey}:`, (cd as any)?.ok, (cd as any)?.message || (cd as any)?.error);
    } catch (e) {
      console.error(`[OAuthCallback] Failed to start poller for ${result.email}:`, e);
    }

    fetch(`${internalBase}/api/email/reconnect`, { method: 'POST', headers: internalWebhookHeaders(), body: '{}' }).catch(() => {});
  }

  const successUrl = `${appUrl}${returnUrl}${returnUrl.includes('?') ? '&' : '?'}oauth_success=1&oauth_email=${encodeURIComponent(result.email)}&oauth_name=${encodeURIComponent(result.name || '')}`;
  return NextResponse.redirect(successUrl);
}
