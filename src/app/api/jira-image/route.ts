import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/admin-auth';

// A live Jira API token used to sit hardcoded directly in this file (and
// therefore in git history) -- removed entirely rather than rotated-and-
// kept, since a secret baked into source is a real exposure regardless of
// whether the token itself later gets revoked. The real, current credential
// now lives only in the app_settings DB table (jira_url/jira_email/
// jira_token), set via a direct SQL insert -- same source getJiraCredentials
// in jira-pg-api.ts already reads, kept as a separate lookup here rather
// than importing that (large, unrelated) module into this small route.
async function getJiraAuth(): Promise<{ base: string; auth: string } | null> {
  try {
    const { pgPool } = await import('@/lib/pg-pool');
    const rows = await pgPool.query(`SELECT key, value FROM app_settings WHERE key IN ('jira_url','jira_email','jira_token')`);
    const s: Record<string, string> = {};
    for (const r of rows.rows) s[r.key] = r.value;
    const email = s.jira_email || process.env.JIRA_EMAIL || '';
    const token = s.jira_token || process.env.JIRA_TOKEN || '';
    if (!token) return null;
    return {
      base: s.jira_url || process.env.JIRA_BASE_URL || 'https://cf2020.atlassian.net',
      auth: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64'),
    };
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  // Logged-in users only. Images in tickets load through a plain <img src>,
  // which sends the session cookie, so this does not affect them.
  const auth = await requireUser(req);
  if (!auth.ok) return new NextResponse(null, { status: auth.status });

  const { searchParams } = new URL(req.url);
  const id  = searchParams.get('id');
  const url = searchParams.get('url'); // direct URL fallback

  try {
    const creds = await getJiraAuth();
    if (!creds) return NextResponse.json({ error: 'Jira credentials not configured' }, { status: 500 });

    // The Jira credentials are only ever sent to the configured Jira site.
    // Before, ?url= could be any address: the server sent the Jira API
    // token to it and returned whatever it answered.
    let target: string | null = null;
    if (id) {
      if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
      target = `${creds.base.replace(/\/$/, '')}/rest/api/3/attachment/content/${id}`;
    } else if (url) {
      let parsed: URL;
      let jiraOrigin: string;
      try {
        parsed = new URL(url);
        jiraOrigin = new URL(creds.base).origin;
      } catch {
        return NextResponse.json({ error: 'Invalid url' }, { status: 400 });
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return NextResponse.json({ error: 'Invalid url' }, { status: 400 });
      }
      if (parsed.origin !== jiraOrigin) {
        // An image hosted outside Jira (an "external" media node): let the
        // browser load it directly. The server neither fetches it nor sends
        // the Jira credentials anywhere but Jira.
        return NextResponse.redirect(parsed.toString(), 302);
      }
      target = parsed.toString();
    }
    if (!target) return NextResponse.json({ error: 'Missing id or url' }, { status: 400 });

    // Jira serves attachment bytes through a redirect to its media host;
    // fetch drops the Authorization header on a redirect to another origin.
    const res = await fetch(target, {
      headers: { Authorization: creds.auth },
      redirect: 'follow',
    });

    if (!res.ok) return new NextResponse(null, { status: res.status });

    // Serve images as images; anything else only as a download, so a
    // response can never be shown as a page from this site.
    const upstreamType = (res.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
    const isImage = upstreamType.startsWith('image/') && upstreamType !== 'image/svg+xml';
    const buffer = await res.arrayBuffer();
    const headers: Record<string, string> = {
      'Content-Type': isImage ? upstreamType : 'application/octet-stream',
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    };
    if (!isImage) headers['Content-Disposition'] = 'attachment';
    return new NextResponse(buffer, { headers });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
