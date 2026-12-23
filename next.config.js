/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Next 14 only calls src/instrumentation.ts's register() in production
  // (never in `next dev`) AND only when this flag is on — without it, the
  // file's register() function is dead code. This is what actually starts
  // the email-poller bootstrap and the periodic SLA breach-warning check on
  // server boot; neither was ever running without this.
  experimental: {
    instrumentationHook: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  productionBrowserSourceMaps: false,
  // The app never uses next/image. Next 14's image optimizer (/_next/image)
  // has unfixed remote-code-execution advisories (SVG/AVIF) that are only
  // patched in Next 15.5+/16, so it is switched off here. The endpoint is
  // also blocked in src/middleware.ts.
  images: {
    unoptimized: true,
  },
  // OAuth discovery documents for the Claude (MCP) connector. Served from
  // ordinary API routes; Claude looks for them at these fixed /.well-known
  // paths (including the "/api/mcp"-suffixed form for the resource).
  async rewrites() {
    return [
      { source: '/.well-known/oauth-protected-resource', destination: '/api/oauth/metadata/protected-resource' },
      { source: '/.well-known/oauth-protected-resource/:path*', destination: '/api/oauth/metadata/protected-resource' },
      { source: '/.well-known/oauth-authorization-server', destination: '/api/oauth/metadata/authorization-server' },
      { source: '/.well-known/oauth-authorization-server/:path*', destination: '/api/oauth/metadata/authorization-server' },
      { source: '/.well-known/openid-configuration', destination: '/api/oauth/metadata/authorization-server' },
    ];
  },
  async headers() {
    return [
      {
        // /uploads/* and /api/uploads/* are excluded here and given their own
        // relaxed rules below -- the blanket X-Frame-Options: DENY +
        // frame-ancestors 'none' applied to every route also applied to
        // uploaded files, which blocked the app's own same-origin
        // attachment-preview <iframe> (a PDF opened from a ticket's
        // Attachments list showed Chrome's "refused to connect", its wording
        // for a framing violation, not an actual network failure) -- DENY
        // means "never embeddable in ANY iframe, including this app
        // embedding its own files." /api/uploads/* is a SEPARATE serving
        // path from /uploads/* (jira-pg-api.ts's own handler for files
        // embedded inline in a description/comment via the rich-text editor,
        // as opposed to the Next.js static-file route for formal ticket
        // "Attachments") -- confirmed for real on CF-33288: an inline PDF
        // chip in the description hit this exact same framing error even
        // after the /uploads/* fix was deployed, since that fix's exclusion
        // pattern never matched "api/uploads/..." (it only excludes paths
        // starting with "uploads/", not "api/uploads/").
        source: '/((?!uploads/|api/uploads/).*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // Browsers only honour this over HTTPS: once seen, they refuse to
          // load the site over plain http for 180 days. No includeSubDomains,
          // so other sites on the parent domain are unaffected.
          { key: 'Strict-Transport-Security', value: 'max-age=15552000' },
          // The old XSS auditor this header controlled is gone from modern
          // browsers and could itself be abused; '0' is the current advice.
          { key: 'X-XSS-Protection', value: '0' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          // Hotjar needs every one of the hotjar.com/hotjar.io entries below; with a partial
          // list the snippet fails in a way that looks like it simply never loaded. frame-src and
          // worker-src are spelled out because without them both fall back to default-src 'self',
          // which blocks Hotjar's consent iframe and its blob: worker. frame-ancestors stays
          // 'none' -- it governs who may embed THIS app, which Hotjar does not need.
          // frame-src needs blob: too (separate from the worker-src blob: above): the KB
          // article viewer and ticket-attachment viewer open a PDF in an <iframe src="blob:...">
          // built from the fetched file's bytes (KbFileViewer.tsx's BlobFrame) -- without
          // blob: listed here, CSP's frame-src treats that blob: URL as a distinct scheme
          // that 'self' does NOT cover (even though the blob was created by this same page),
          // and Edge blocks it with "This content is blocked. Contact the site owner to fix
          // the issue." -- confirmed live on a KB article's PDF preview.
          { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://static.hotjar.com https://script.hotjar.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: https://script.hotjar.com; connect-src 'self' https: https://*.hotjar.com https://*.hotjar.io wss://*.hotjar.com; frame-src 'self' blob: https://vars.hotjar.com; worker-src 'self' blob:; frame-ancestors 'none';" },
        ],
      },
      {
        // Not /api/uploads/*: those files never change once written (each
        // upload gets a new random folder), and the handler marks them
        // cacheable. "no-store" here made every view of a ticket re-download
        // its videos and images from scratch.
        source: '/api/((?!uploads/).*)',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      {
        // Relaxed to SAMEORIGIN so the app's own attachment-preview iframe
        // (image/PDF/etc. opened from a ticket) can actually embed these
        // files -- still blocks any THIRD-PARTY site from framing them,
        // just no longer blocks this app from framing its own uploads.
        source: '/uploads/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self';" },
        ],
      },
      {
        // Same relaxation as /uploads/(.*) above, for the SEPARATE serving
        // path jira-pg-api.ts uses for files embedded inline in a
        // description/comment (e.g. a PDF/image chip pasted into the
        // rich-text editor) -- see the exclusion-pattern comment on the
        // blanket rule above for why this needed its own explicit rule
        // rather than being covered by the /uploads/(.*) one.
        source: '/api/uploads/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self';" },
        ],
      },
    ];
  },
};
module.exports = nextConfig;
