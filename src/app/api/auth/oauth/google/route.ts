/**
 * GET /api/auth/oauth/google?spaceKey=INFRA&returnUrl=...
 * Redirects user to Google OAuth consent screen.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getGoogleAuthUrl } from '@/lib/oauth-service';
import { createOAuthState, safeReturnPath } from '@/lib/oauth-state';
import { requireUser, canManageSpaceEmail } from '@/lib/admin-auth';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const spaceKey  = searchParams.get('spaceKey')  || 'INFRA';
  const returnUrl = safeReturnPath(searchParams.get('returnUrl'), `/spaces/${spaceKey}/settings?tab=email`);
  const department = searchParams.get('department') || '';

  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    const base = returnUrl.includes('?') ? returnUrl : `${returnUrl}?tab=email`;
    return NextResponse.redirect(
      new URL(`${base}&oauth_error=GOOGLE_CLIENT_ID+is+not+configured+in+.env.local`, req.url)
    );
  }

  const appUrl      = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:8080';
  const redirectUri = `${appUrl}/api/auth/oauth/google/callback`;
  // Google is only used to connect a mailbox to a space: email managers only.
  const auth = await requireUser(req);
  if (!auth.ok) return NextResponse.redirect(new URL('/auth/login', req.url));
  if (!(await canManageSpaceEmail(auth.userId, auth.role, spaceKey, department || null))) {
    const base = returnUrl.includes('?') ? returnUrl : `${returnUrl}?tab=email`;
    return NextResponse.redirect(new URL(`${base}&oauth_error=${encodeURIComponent('Only space or queue admins can connect email for this space.')}`, req.url));
  }

  const res = new NextResponse(null, { status: 307 });
  const state = createOAuthState(res, { spaceKey, returnUrl });
  res.headers.set('Location', getGoogleAuthUrl(redirectUri, state));
  return res;
}
