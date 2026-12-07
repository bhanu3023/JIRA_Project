'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';

/** Thin wrapper so layout.tsx (a server component) can use next-themes'
 * provider, which is itself a client component. attribute="class" matches
 * tailwind.config.ts's darkMode:'class'. By explicit request: always light
 * until someone manually toggles Dark in the profile menu, regardless of
 * OS/browser preference -- enableSystem defaults to true in next-themes, so
 * it's set false here, not just omitted. Once toggled, next-themes persists
 * that choice to localStorage itself (key "theme") and re-applies it on
 * every later load. */
export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="light" enableSystem={false}>
      {children}
    </NextThemesProvider>
  );
}
