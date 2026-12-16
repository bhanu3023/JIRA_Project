'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { api } from '@/lib/api';

// Tells the server which page this signed-in person has open, for the admin
// Live activity view: on every page change, every 30s while the tab is open,
// and when the tab goes to the background or comes back. Renders nothing.
const HEARTBEAT_MS = 30_000;

export default function PresenceTracker() {
  const pathname = usePathname();
  const lastSent = useRef(0);

  useEffect(() => {
    const send = () => {
      lastSent.current = Date.now();
      api.request('/presence', {
        method: 'POST',
        body: JSON.stringify({
          path: window.location.pathname + window.location.search,
          title: document.title,
          visible: document.visibilityState === 'visible',
        }),
      }).catch(() => { /* presence is best-effort */ });
    };

    send();
    const timer = window.setInterval(() => {
      if (Date.now() - lastSent.current >= HEARTBEAT_MS - 1000) send();
    }, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', send);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', send);
    };
  }, [pathname]);

  return null;
}
