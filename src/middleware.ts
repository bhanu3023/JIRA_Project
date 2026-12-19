import { NextResponse } from 'next/server';

// Blocks Next's built-in image optimizer. This app never uses next/image,
// and Next 14's optimizer has unfixed remote-code-execution advisories
// (SVG/AVIF) that are only patched in Next 15.5+/16. Runs for this one path
// only (see matcher), so no other request is affected.
export function middleware() {
  return new NextResponse(null, { status: 404 });
}

export const config = {
  matcher: ['/_next/image'],
};
