'use client';

interface SpaceIconProps {
  icon?: string | null;
  spaceKey: string;
  spaceName?: string | null;
  spaceType?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

// Parse icon JSON: { emoji, bg } or plain emoji string
function parseIcon(icon?: string | null): { emoji: string; bg: string } | null {
  if (!icon) return null;
  try {
    const parsed = JSON.parse(icon);
    if (parsed.emoji) return parsed;
  } catch {}
  // Plain emoji string
  if (icon.length <= 4) return { emoji: icon, bg: '#6366f1' };
  return null;
}

const SPACE_TONES: { bg: string; fg: string; ring: string }[] = [
  { bg: '#EEF2FF', fg: '#4338CA', ring: '#C7D2FE' }, // indigo
  { bg: '#ECFEFF', fg: '#0E7490', ring: '#A5F3FC' }, // cyan
  { bg: '#F0FDF4', fg: '#15803D', ring: '#BBF7D0' }, // green
  { bg: '#FFF7ED', fg: '#C2410C', ring: '#FED7AA' }, // orange
  { bg: '#FDF2F8', fg: '#BE185D', ring: '#FBCFE8' }, // pink
  { bg: '#F5F3FF', fg: '#6D28D9', ring: '#DDD6FE' }, // violet
  { bg: '#EFF6FF', fg: '#1D4ED8', ring: '#BFDBFE' }, // blue
  { bg: '#FEFCE8', fg: '#A16207', ring: '#FEF08A' }, // amber
];

function hashKey(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.toUpperCase().charCodeAt(i)) >>> 0;
  return h;
}

function getNameInitials(name?: string | null, key?: string): string {
  if (name && name.trim()) {
    const words = name.trim().split(/\s+/);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }
  return (key || '').slice(0, 2).toUpperCase();
}

export default function SpaceIcon({ icon, spaceKey, spaceName, spaceType, size = 'sm', className = '' }: SpaceIconProps) {
  const parsed = parseIcon(icon);

  const dim = size === 'lg' ? 'w-10 h-10 rounded-lg' : size === 'md' ? 'w-8 h-8 rounded-lg' : 'w-6 h-6 rounded-md';

  if (parsed) {
    return (
      <span
        className={`${dim} flex items-center justify-center flex-shrink-0 ${className}`}
        style={{ lineHeight: 1, fontSize: size === 'lg' ? '18px' : size === 'md' ? '14px' : '12px' }}
      >
        {parsed.emoji}
      </span>
    );
  }

  // Fallback: initials on a soft tint. Each space gets its own colour, picked
  // from its key, so spaces are easy to tell apart and keep the same colour on
  // every page.
  const tone = SPACE_TONES[hashKey(spaceKey || spaceName || '') % SPACE_TONES.length];
  const fontSize = size === 'lg' ? '13px' : size === 'md' ? '11px' : '9.5px';

  return (
    <span
      className={`${dim} flex items-center justify-center flex-shrink-0 font-bold ${className}`}
      style={{ background: tone.bg, color: tone.fg, boxShadow: `inset 0 0 0 1px ${tone.ring}`, fontSize, letterSpacing: '0.02em' }}
    >
      {getNameInitials(spaceName, spaceKey)}
    </span>
  );
}
