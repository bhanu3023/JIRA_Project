import crypto from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';

// Signed, browser-bound OAuth `state`.
//
// The state used to be plain base64 JSON that the callback trusted as-is,
// so anyone could craft one: a returnUrl like "@evil.com" turned the
// callback into an open redirect, and a forged state could link a mailbox
// to any space. Now the state is HMAC-signed with JWT_SECRET, expires after
// 30 minutes, and carries a random nonce that must match a short-lived
// httpOnly cookie set in the same browser when the flow started (so a
// sign-in started by someone else can't be completed in your browser).

const NONCE_COOKIE = 'oauth_nonce';
const MAX_AGE_MS = 30 * 60_000;

function secret(): string {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET environment variable is required and must not be empty.');
  return process.env.JWT_SECRET;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', secret()).update(`oauth-state:${payload}`).digest('base64url');
}

/** Builds the signed state and sets the matching nonce cookie on `res`. */
export function createOAuthState(res: NextResponse, data: Record<string, unknown>): string {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ ...data, nonce, ts: Date.now() })).toString('base64url');
  res.cookies.set(NONCE_COOKIE, nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax', // sent on the top-level redirect back from the provider
    path: '/api/auth/oauth',
    maxAge: MAX_AGE_MS / 1000,
  });
  return `${payload}.${sign(payload)}`;
}

/** Returns the state's data, or null if it is forged, expired or from another browser. */
export function readOAuthState(req: NextRequest, state: string): Record<string, any> | null {
  const dot = state.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = state.slice(0, dot);
  const given = Buffer.from(state.slice(dot + 1));
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let data: Record<string, any>;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  if (!data || typeof data.ts !== 'number' || Date.now() - data.ts > MAX_AGE_MS) return null;
  const cookieNonce = req.cookies.get(NONCE_COOKIE)?.value;
  if (!cookieNonce || cookieNonce !== data.nonce) return null;
  return data;
}

/** Clears the nonce cookie once the flow is finished. */
export function clearOAuthNonce(res: NextResponse): NextResponse {
  res.cookies.set(NONCE_COOKIE, '', { path: '/api/auth/oauth', maxAge: 0 });
  return res;
}

/**
 * A same-site path to send the browser back to, or `fallback`. Rejects
 * anything that isn't a plain path: "//host", "/\host", "@host", full URLs.
 */
export function safeReturnPath(p: unknown, fallback: string): string {
  if (typeof p !== 'string') return fallback;
  if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\')) return fallback;
  if (/[\u0000-\u001f\\]/.test(p)) return fallback;
  return p;
}
