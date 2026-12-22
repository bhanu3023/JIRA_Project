'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Search } from 'lucide-react';
import { formatDate, getIssueStatus } from '@/lib/utils';
import StatusBadge from '@/components/ui/StatusBadge';
import IssueTypeIcon from '@/components/ui/IssueTypeIcon';
import { PriorityIcon } from '@/components/ui/PriorityIcon';
import DotLoader from '@/components/ui/DotLoader';

function extractIssueKey(input: string): string | null {
  const urlMatch = input.match(/\/issues\/([A-Za-z0-9_-]+(?:-[A-Za-z0-9]+)*)(?:\?|#|$)/);
  if (urlMatch) return urlMatch[1];
  const keyMatch = input.trim().match(/^(CF-\d+|[A-Z][A-Z0-9]+-\d+)$/i);
  if (keyMatch) return keyMatch[1].toUpperCase();
  return null;
}

function SearchInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawQuery = searchParams.get('q') || '';
  const issueKey = extractIssueKey(rawQuery);
  const [query, setQuery] = useState(issueKey || rawQuery);
  const [results, setResults] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const handleSearch = async (q = query, pg = 1) => {
    if (!q.trim()) return;
    const key = extractIssueKey(q);
    if (key) {
      router.push(`/issues/${key}`);
      return;
    }
    setLoading(true);
    setError(false);
    try {
      const data = await api.search(q, pg);
      setResults(data.issues);
      setTotal(data.total);
      setPage(data.page || pg);
      setTotalPages(data.totalPages || 1);
      setSearched(true);
    } catch {
      setResults([]);
      setTotal(0);
      setPage(1);
      setTotalPages(1);
      setError(true);
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  // Re-runs whenever ?q= changes, not just once on mount -- this page has no
  // search box of its own (see below), it only ever gets a new query via the
  // header's search bar navigating here again with a different ?q=. With a
  // mount-only effect, staying on this page and searching again from the
  // header silently kept showing the FIRST query's stale results forever.
  useEffect(() => {
    setQuery(issueKey || rawQuery);
    if (issueKey) {
      router.replace(`/issues/${issueKey}`);
      return;
    }
    if (rawQuery) handleSearch(rawQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawQuery]);

  return (
    <div className="space-y-4">
      {/* No search box here by design -- the header's own "Search anything…"
          bar is the single place to type a query; this page previously had a
          second, separately-focused search input right below it, which read
          as a second search bar popping up right after using the first one.
          Refine the query from the header instead of here. */}

      {/* Results header */}
      {searched && !loading && !error && (
        <p className="text-sm text-gray-500">
          {total > 0
            ? `${total.toLocaleString()} ticket${total === 1 ? '' : 's'} for "${query}"${totalPages > 1 ? ` — showing ${results.length} on page ${page} of ${totalPages}. Refine your search or use Filters for more.` : ''}`
            : `No results for "${query}"`}
        </p>
      )}

      {searched && !loading && error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3 flex items-center gap-3">
          <span>Search failed — try again.</span>
          <button onClick={() => handleSearch(query, page)} className="font-medium underline hover:no-underline">Retry</button>
        </div>
      )}

      {/* Without the removed search box's "Searching…" button label, loading
          had no visible indicator at all -- the page just sat blank. */}
      {loading && <DotLoader className="py-16" />}

      {/* Results Table */}
      {!loading && results.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
          <table className="w-full">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-8"></th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-28">Key</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Summary</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-24">Space</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-36">Status</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-20">Priority</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-36">Assignee</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase w-28">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {results.map(issue => {
                const st = getIssueStatus(issue);
                const assigneeName = typeof issue.assignee === 'object' && issue.assignee
                  ? (issue.assignee as any).displayName || (issue.assignee as any).firstName || '--'
                  : issue.assignee || '--';
                return (
                  <tr key={issue.id} className="hover:bg-gray-50">
                    <td className="px-4 py-2.5"><IssueTypeIcon type={issue.type || 'task'} size={14} /></td>
                    <td className="px-4 py-2.5">
                      <Link href={`/issues/${issue.cfKey ?? issue.key}`} className="text-sm text-blue-600 font-medium hover:underline font-mono">
                        {issue.cfKey ?? issue.key}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-sm text-gray-900 truncate max-w-md" title={issue.summary}>{issue.summary}</td>
                    {/* The raw internal space key (e.g. "TESTIN") means nothing to a
                        user -- every other space reference in the app (nav sidebar,
                        breadcrumbs) shows the friendly name ("CloudFuze Board"
                        for that same key) instead. */}
                    <td className="px-4 py-2.5 text-xs text-gray-500">{issue.spaceName || issue.spaceKey}</td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={st} />
                    </td>
                    <td className="px-4 py-2.5"><PriorityIcon priority={issue.priority} size={16} /></td>
                    <td className="px-4 py-2.5 text-xs text-gray-600">{assigneeName}</td>
                    <td className="px-4 py-2.5 text-xs text-gray-500">{formatDate(issue.updatedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {totalPages > 1 && (
            <div className="flex items-center justify-end gap-2 px-4 py-2 border-t border-gray-100 text-xs text-gray-500">
              <button onClick={() => handleSearch(query, page - 1)} disabled={page <= 1} className="px-2 py-1 rounded border border-gray-200 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed">Prev</button>
              <span>Page {page} of {totalPages}</span>
              <button onClick={() => handleSearch(query, page + 1)} disabled={page >= totalPages} className="px-2 py-1 rounded border border-gray-200 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed">Next</button>
            </div>
          )}
        </div>
      )}

      {searched && results.length === 0 && !loading && !error && (
        <div className="text-center py-16 text-gray-400">
          <Search size={40} className="mx-auto mb-3 opacity-30" />
          <p className="text-sm">No tickets found for "{query}"</p>
        </div>
      )}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center h-64"><div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full" /></div>}>
      <SearchInner />
    </Suspense>
  );
}
