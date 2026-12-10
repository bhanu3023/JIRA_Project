'use client';

import { useState, useRef, useEffect } from 'react';

// Same default quick-reaction set Jira's own comment reaction picker offers.
const QUICK_EMOJIS = ['👍', '👏', '🔥', '❤️', '😯', '🤔'];

export default function CommentReactions({
  reactions, currentUserId, onToggle, className = '', members = [],
}: {
  reactions: Record<string, string[]> | null | undefined;
  currentUserId?: string | null;
  onToggle: (emoji: string) => void;
  className?: string;
  // Reactions only ever store reactor user IDs ({"👍": ["userId1", ...]}), so
  // resolving those to a hover list of names needs the space's member list --
  // same objects the Assignee/Reporter pickers already load.
  members?: any[];
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const nameById = new Map(
    members.map((m: any) => {
      const u = m.user || m;
      return [u.id, `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Unknown user'];
    })
  );

  useEffect(() => {
    if (!pickerOpen) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setPickerOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [pickerOpen]);

  const entries = Object.entries(reactions || {}).filter(([, users]) => Array.isArray(users) && users.length > 0);

  return (
    <div ref={ref} className={`relative flex items-center gap-1 flex-wrap ${className}`}>
      {entries.map(([emoji, users]) => {
        const mine = !!currentUserId && users.includes(currentUserId);
        const names = users.map((uid) => nameById.get(uid) || (uid === currentUserId ? 'You' : 'Unknown user'));
        return (
          <div
            key={emoji}
            className="relative"
            onMouseEnter={() => setHoveredEmoji(emoji)}
            onMouseLeave={() => setHoveredEmoji(null)}
          >
            <button
              onClick={(e) => { e.stopPropagation(); onToggle(emoji); }}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[13px] border transition-colors ${
                mine ? 'bg-blue-50 border-blue-300 text-blue-700' : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
              }`}
            >
              <span className="text-[15px] leading-none">{emoji}</span>
              <span className="font-medium">{users.length}</span>
            </button>
            {/* Custom hover card instead of the native `title` tooltip -- the
                browser's own version is unstyled, slow to appear, and clips
                long name lists with no wrapping. */}
            {hoveredEmoji === emoji && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-30 max-w-[220px] whitespace-normal text-center bg-gray-900 text-white text-[11.5px] leading-snug px-2.5 py-1.5 rounded-md shadow-lg pointer-events-none">
                <div className="font-medium">{names.join(', ')}</div>
                {mine && <div className="text-gray-300 text-[10px] mt-0.5">Click to remove your reaction</div>}
                <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-gray-900" />
              </div>
            )}
          </div>
        );
      })}
      {/* "+😊" hover trigger, matching Jira's own comment action row */}
      <button
        onClick={(e) => { e.stopPropagation(); setPickerOpen((v) => !v); }}
        title="Add reaction"
        className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-[18px] leading-none text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors ${entries.length === 0 ? 'opacity-0 group-hover/comment:opacity-100' : ''}`}
      >
        {entries.length === 0 ? '☺' : '+'}
      </button>
      {pickerOpen && (
        <div className="absolute bottom-full left-0 mb-1 z-20 flex items-center gap-1 bg-white border border-gray-200 rounded-full shadow-lg px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
          {QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              onClick={(e) => { e.stopPropagation(); onToggle(emoji); setPickerOpen(false); }}
              className="text-[20px] hover:scale-125 transition-transform"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
