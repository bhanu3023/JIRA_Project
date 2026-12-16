'use client';

import { resolveStatusColor, cn } from '@/lib/utils';

// One status pill for every ticket list (Home, Filters, My assigned, Search,
// linked tickets): same colours the app already uses, one shape and size,
// so "In Progress" looks the same everywhere.
export default function StatusBadge({
  status,
  fallback = 'Open',
  size = 'sm',
  className,
}: {
  status?: { name?: string; color?: string; category?: string } | null;
  fallback?: string;
  size?: 'xs' | 'sm';
  className?: string;
}) {
  const color = status ? resolveStatusColor(status) : '#6B7280';
  return (
    <span
      title={status?.name || fallback}
      className={cn(
        'inline-flex max-w-full items-center whitespace-nowrap rounded-md font-semibold leading-5 text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.12)]',
        size === 'xs' ? 'px-1.5 text-[10.5px]' : 'px-2 text-[11px]',
        className,
      )}
      style={{ backgroundColor: color }}
    >
      <span className="truncate">{status?.name || fallback}</span>
    </span>
  );
}
