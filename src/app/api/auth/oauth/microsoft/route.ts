/**
 * GET /api/auth/oauth/microsoft?spaceKey=INFRA&returnUrl=/spaces/INFRA/settings?tab=email
 * Redirects user to Microsoft OAuth consent screen.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getMicrosoftAuthUrl } from '@/lib/oauth-service';
import { createOAuthState, safeReturnPath } from '@/lib/oauth-state';
import { requireUser, canManageSpaceEmail } from '@/lib/admin-auth';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const spaceKey  = searchParams.get('spaceKey')  || 'INFRA';
  // Only a plain path on this site (was: any string, appended to the app
  // URL after sign-in -- "@evil.com" made it an open redirect).
  const returnUrl = safeReturnPath(searchParams.get('returnUrl'), `/spaces/${spaceKey}/settings?tab=email`);

  const clientId = process.env.MICROSOFT_CLIENT_ID;
  if (!clientId) {
    const mode = searchParams.get('mode') || 'email';
    if (mode === 'login') {
      return NextResponse.redirect(
        new URL('/auth/login?oauth_error=MICROSOFT_CLIENT_ID+is+not+configured', req.url)
      );
    }
    const base = returnUrl.includes('?') ? returnUrl : `${returnUrl}?tab=email`;
    return NextResponse.redirect(
      new URL(`${base}&oauth_error=MICROSOFT_CLIENT_ID+is+not+configured+in+.env.local`, req.url)
    );
  }

  // Always use the configured public URL for redirectUri — must match Azure AD exactly.
  // Never compute from request headers (x-forwarded-host can differ between proxy layers).
  const appUrl      = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://ticketing.fuzepilot.ai').replace(/\/$/, '');
  const redirectUri = `${appUrl}/api/auth/oauth/microsoft/callback`;
  const mode        = searchParams.get('mode') || 'email';
  const loginHint   = searchParams.get('loginHint') || '';
  const department  = searchParams.get('department') || '';
  // See the senderOnly comment in the callback route: refreshes this
  // account's OAuth token for outbound Graph sending without also
  // (re-)registering it as an inbound Connected email account.
  const senderOnly  = searchParams.get('senderOnly') === 'true';

  // Connecting a mailbox to a space (every mode except sign-in) needs a
  // logged-in user who manages that space's or queue's email. Before,
  // anyone could link their own mailbox to any space, feeding its mail
  // into that space's ticket queue.
  if (mode !== 'login') {
    const auth = await requireUser(req);
    if (!auth.ok) return NextResponse.redirect(new URL('/auth/login', req.url));
    if (!(await canManageSpaceEmail(auth.userId, auth.role, spaceKey, department || null))) {
      const base = returnUrl.includes('?') ? returnUrl : `${returnUrl}?tab=email`;
      return NextResponse.redirect(new URL(`${base}&oauth_error=${encodeURIComponent('Only space or queue admins can connect email for this space.')}`, req.url));
    }
  }

  const res = new NextResponse(null, { status: 307 });
  const state = createOAuthState(res, { spaceKey, returnUrl, mode, loginHint, department, senderOnly });
  res.headers.set('Location', getMicrosoftAuthUrl(redirectUri, state, loginHint, mode === 'login' ? 'login' : 'email'));
  return res;
}
