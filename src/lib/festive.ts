'use client';

import { useEffect, useState } from 'react';

// Holiday decorations (string lights + snowfall) switch themselves on for
// December through Jan 6 and off again after, so nobody has to remember to
// rip them out. Anyone who finds them distracting can turn them off for
// their own browser from the profile menu.
// v2: the switch used to be in everyone's profile menu, and people who turned
// it off then were stuck with it off once the switch became admin-only. A new
// key resets every old opt-out, so the theme shows for everyone again; only
// admins (who still have the switch) can turn it off from here on.
const OPT_OUT_KEY = 'festive_effects_off_v2';
const CHANGE_EVENT = 'festive-change';

export function isFestiveSeason(d: Date = new Date()): boolean {
  const m = d.getMonth();
  return m === 11 || (m === 0 && d.getDate() <= 6);
}

function readOptOut(): boolean {
  try { return localStorage.getItem(OPT_OUT_KEY) === '1'; } catch { return false; }
}

export function setFestiveEnabled(on: boolean) {
  try {
    if (on) localStorage.removeItem(OPT_OUT_KEY);
    else localStorage.setItem(OPT_OUT_KEY, '1');
  } catch { /* storage blocked -- the toggle just won't persist */ }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

// Initial value is the date check alone (identical on server and client, so
// no hydration mismatch and no layout jump on load); the per-browser opt-out
// is applied right after mount.
export function useFestive(): boolean {
  const [on, setOn] = useState(() => isFestiveSeason());
  useEffect(() => {
    const sync = () => setOn(isFestiveSeason() && !readOptOut());
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return on;
}
