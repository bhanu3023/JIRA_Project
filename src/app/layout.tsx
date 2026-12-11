import './globals.css';
import { Suspense } from 'react';
import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import Script from 'next/script';
import RootLayoutClient from '@/components/layout/RootLayoutClient';
import ThemeProvider from '@/components/layout/ThemeProvider';
import SnowfallCanvas from '@/components/layout/SnowfallCanvas';

const inter = Inter({ subsets: ['latin'] });

// A raw <title> JSX tag here (as this used to be) always wins over any child
// route's generateMetadata, since Next's metadata system doesn't know about
// it — no page could ever set its own title. Using the metadata export
// instead makes this just the default, so a route like /issues/[issueKey]
// can override just the title while still inheriting everything else here.
export const metadata: Metadata = {
  title: 'Neutara Technologies Ticketing',
  description: 'Neutara Technologies Ticketing - Unified Support Platform',
  icons: { icon: '/neutara-logo.png' },
};

// There was no viewport meta tag anywhere in the app at all -- every mobile
// browser rendered the whole site at a fake desktop width (~980px) and
// shrank it to fit, making everything tiny and forcing pinch-zoom to read
// or tap anything, independent of how responsive any individual page's own
// CSS was. This is the single prerequisite every other mobile fix in this
// app depends on. width=device-width matches the real screen; initial
// scale 1 with user-scalable left on (no maximumScale/userScalable:false)
// so pinch-zoom still works for anyone who wants it -- only the broken
// default scaling is fixed, not zoom itself taken away.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning is the documented requirement for next-themes:
    // it sets the dark/light class on <html> via an inline script before
    // React hydrates (so there's no light-mode flash on a dark-preferring
    // browser), which React would otherwise flag as a server/client mismatch.
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.className} antialiased bg-[#F4F5F7] text-[#172B4D] dark:bg-gray-900 dark:text-gray-100 min-h-screen overflow-x-hidden`}>
        {/* Serves public/runtime-config.js, which sets window.__APP_CONFIG__. beforeInteractive so
            it runs before the app bundle evaluates src/config/runtimeConfig.ts -- with any later
            strategy the bundle would read an undefined config and fall back to the baked-in
            build-time value, defeating the point of a runtime-editable file. */}
        <Script src="/runtime-config.js" strategy="beforeInteractive" />
        <ThemeProvider>
          <Suspense
            fallback={
              <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
                <div className="flex items-center justify-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-blue-500 animate-bounce" style={{animationDelay:'-0.3s'}} />
                  <span className="h-2.5 w-2.5 rounded-full bg-blue-500 animate-bounce" style={{animationDelay:'-0.15s'}} />
                  <span className="h-2.5 w-2.5 rounded-full bg-blue-500 animate-bounce" style={{animationDelay:'0s'}} />
                </div>
              </div>
            }
          >
            <RootLayoutClient>{children}</RootLayoutClient>
          </Suspense>
        </ThemeProvider>
        {/* Mounted once here, truly outside the auth/app branching in
            RootLayoutClient, so it's the one instance that covers every
            route -- including /auth/login -- without re-mounting on
            navigation. Fixed + pointer-events-none, so it never affects
            layout or blocks a click underneath it. */}
        <SnowfallCanvas />
      </body>
    </html>
  );
}
