'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';

/** Thin wrapper so layout.tsx (a server component) can use next-themes'
 * provider, which is itself a client component. attribute="class" matches
 * tailwind.config.ts's darkMode:'class'; defaultTheme="system" +
 * enableSystem means a user who's never touched the toggle gets their OS/
 * browser preference, and next-themes persists any manual override to
 * localStorage itself (key "theme") and re-applies it on every load. */
export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem>
      {children}
    </NextThemesProvider>
  );
}
