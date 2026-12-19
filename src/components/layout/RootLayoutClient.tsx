'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store';
import { initHotjar, identifyHotjarUser } from '@/analytics/hotjar';
import Sidebar from '@/components/layout/Sidebar';
import Header from '@/components/layout/Header';
import DotLoader from '@/components/ui/DotLoader';
import NavigationLoader from '@/components/ui/NavigationLoader';
import ChunkErrorReloader from '@/components/layout/ChunkErrorReloader';
import ChristmasGarland from '@/components/layout/ChristmasGarland';
import PresenceTracker from '@/components/layout/PresenceTracker';

export default function RootLayoutClient({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, initializing, loadUser, sidebarOpen, loadDisabledPriorities } = useStore(
    useShallow((s) => ({
      user: s.user,
      isAuthenticated: s.isAuthenticated,
      initializing: s.initializing,
      loadUser: s.loadUser,
      sidebarOpen: s.sidebarOpen,
      loadDisabledPriorities: s.loadDisabledPriorities,
    })),
  );
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const isAuthPage = pathname.startsWith('/auth');

  useEffect(() => {
    // Never on an /auth/* page (login/register/oauth-callback) -- there's
    // no reason to check "am I logged in" on the login form itself, and
    // doing so was the direct cause of a real, confirmed reload loop: a
    // logged-out visit to /auth/login called loadUser() -> GET /auth/me ->
    // 401 -> api.ts's 401 handler force-navigated to /auth/login (the page
    // already showing) -> full remount -> loadUser() fires again -> 401
    // again -> loop, locking every user out of logging in at all right
    // after every session was force-invalidated. (oauth-callback still
    // calls loadUser() itself, directly, to confirm its own session after
    // the redirect -- this skip doesn't affect that.)
    if (isAuthPage) return;
    loadUser();
    loadDisabledPriorities();
  }, [loadUser, loadDisabledPriorities, isAuthPage]);

  // Session recording. No-ops when no Hotjar site ID is configured, which is the default.
  // Runs above the isAuthPage early return so /auth/login and /auth/register are recorded too --
  // a session that never gets past the login form is one of the more useful ones to watch.
  useEffect(() => {
    initHotjar();
  }, []);

  // Attributed here rather than on mount because `user` is null until loadUser()'s /api/me-
  // equivalent resolves. Fires for any signed-in user, including one whose role is missing or
  // unrecognised -- those sessions are often the interesting ones, since they mean somebody was
  // granted access that never actually reached them.
  useEffect(() => {
    if (user?.id) identifyHotjarUser(user);
  }, [user]);

  // Auto-reconnect IMAP pollers once per authenticated session (not on auth pages)
  useEffect(() => {
    if (isAuthPage) return;
    const sessionKey = 'pollers_reconnected_at';
    // At most once every 30 minutes per browser -- localStorage, not
    // sessionStorage, so every new tab doesn't count as a fresh session. The
    // server also restarts stopped pollers on its own every 5 minutes
    // (instrumentation.ts), so this is only a backstop.
    let last = 0;
    try { last = Number(localStorage.getItem(sessionKey) || 0); } catch {}
    if (Date.now() - last < 30 * 60 * 1000) return;
    try { localStorage.setItem(sessionKey, String(Date.now())); } catch {}
    fetch('/api/email/reconnect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(r => r.json())
      .then(d => { if (d.started?.length) console.log('[App] Auto-reconnected pollers:', d.started); })
      .catch(() => {});
  }, [isAuthPage]);

  // Redirect to login if not authenticated after init
  useEffect(() => {
    if (!initializing && !isAuthenticated && !isAuthPage) {
      router.replace('/auth/login');
    }
  }, [initializing, isAuthenticated, isAuthPage, router]);

  if (isAuthPage) {
    return <><ChristmasGarland /><ChunkErrorReloader /><main className="min-h-screen bg-white">{children}</main></>;
  }

  if (initializing || (!isAuthenticated && !isAuthPage)) {
    return (
      <div className="flex h-screen flex-col bg-white">
        <ChristmasGarland />
        <ChunkErrorReloader />
        <div className="flex flex-1 items-center justify-center">
          <DotLoader />
        </div>
      </div>
    );
  }

  // flex-col, with the garland as its own fixed-height row above a flex-1
  // (min-h-0, so its own internal overflow-auto main still clips correctly
  // instead of growing past its share) row for the actual app shell -- the
  // garland takes a slice off the top of the viewport instead of pushing
  // the whole page taller, so the sidebar/header/main's existing h-screen-
  // based sizing and internal scrolling are otherwise untouched.
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white dark:bg-slate-900">
      <ChristmasGarland />
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <ChunkErrorReloader />
        {isAuthenticated && <Sidebar />}
        {/* max-sm:ml-0 -- below the sm breakpoint the sidebar is an
            off-canvas overlay (see Sidebar.tsx), not part of the layout
            flow, so reserving 288px/60px of margin for it here just wasted
            most of a phone's actual screen width for nothing visible. */}
        <div
          className={`flex flex-1 flex-col overflow-hidden max-sm:ml-0 ${isAuthenticated && sidebarOpen ? 'ml-72' : isAuthenticated ? 'ml-[60px]' : ''}`}
        >
          {isAuthenticated && <Header />}
          {isAuthenticated && <PresenceTracker />}
          <div className="relative flex-1 overflow-hidden">
            <NavigationLoader />
            <main className="h-full overflow-auto bg-[#FAFBFC] dark:bg-slate-900">{children}</main>
          </div>
        </div>
      </div>
    </div>
  );
}
