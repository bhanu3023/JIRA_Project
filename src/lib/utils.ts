import { clsx, type ClassValue } from 'clsx';

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

export const priorityColors: Record<string, string> = {
  highest: '#E11D48',
  high:    '#D97706',
  medium:  '#7C3AED',
  low:     '#0891B2',
  lowest:  '#64748B',
};

export const priorityIcons: Record<string, string> = {
  highest: '⬆⬆',
  high: '⬆',
  medium: '➡',
  low: '⬇',
  lowest: '⬇⬇',
};

export const typeIcons: Record<string, { icon: string; color: string }> = {
  epic:            { icon: '', color: '#6554C0' },
  story:           { icon: '', color: '#36B37E' },
  task:            { icon: '', color: '#0065FF' },
  bug:             { icon: '', color: '#FF5630' },
  subtask:         { icon: '', color: '#0065FF' },
  service_request: { icon: '', color: '#00B8D9' },
  incident:        { icon: '', color: '#FF7452' },
};

export function getInitials(firstName?: string, lastName?: string): string {
  return `${(firstName || '')[0] || ''}${(lastName || '')[0] || ''}`.toUpperCase();
}

// Builds the exact same mention markup RichTextEditor's own insertMention()
// produces when someone types "@" and picks a person -- a "Reply" button on
// an existing comment seeds this into the composer instead (this app has no
// real threaded replies, just Jira's own convention of @mentioning whoever
// you're replying to). Matching the markup exactly matters: the comment
// POST handler detects who to notify by regex-matching data-userid="..." in
// the body, and renderCommentBody's own styling keys off the "mention"
// class -- a differently-shaped span would neither notify nor render right.
export function buildMentionHtml(member: { id: string; firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  const name = `${member.firstName || ''} ${member.lastName || ''}`.trim() || member.email || 'User';
  return `<span class="mention" data-userid="${member.id}" contenteditable="false" style="color:#0052CC;background:#DEEBFF;border-radius:3px;padding:1px 6px;font-weight:600;font-size:13px;cursor:pointer;" title="${member.email || name}">@${name}</span>&nbsp;`;
}

export function formatDate(date: string | undefined): string {
  if (!date) return '';
  return new Date(date).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

export function formatDateTime(date: string | undefined): string {
  if (!date) return '';
  return new Date(date).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** Jira-style: "17/Sep/25 9:04 PM" */
export function formatJiraDateTime(date: string | undefined | null): string {
  if (!date) return '—';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '—';
  const day   = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleString('en-US', { month: 'short' });
  const year  = String(d.getFullYear()).slice(2);
  const time  = d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${day}/${month}/${year} ${time}`;
}

export type IssueStatusShape = {
  id: string;
  name: string;
  color: string;
  category?: string;
};

const STATUS_CATEGORY_COLORS: Record<string, string> = {
  done: '#10B981',
  in_progress: '#3B82F6',
  todo: '#64748B',
};

const STATUS_NAME_COLORS: Record<string, string> = {
  'resolved': '#10B981',
  'done': '#10B981',
  'closed': '#10B981',
  'completed': '#10B981',
  'fixed': '#10B981',
  'in progress': '#3B82F6',
  'in review': '#60A5FA',
  'active': '#3B82F6',
  'in development': '#3B82F6',
  'open': '#64748B',
  'to do': '#64748B',
  'new': '#64748B',
  'backlog': '#64748B',
  'on hold': '#F59E0B',
  'waiting': '#F59E0B',
  'blocked': '#EF4444',
  'cancelled': '#EF4444',
  'rejected': '#EF4444',
};

export function resolveStatusColor(status: { name?: string; color?: string; category?: string }): string {
  const name = (status.name || '').toLowerCase().trim();
  if (STATUS_NAME_COLORS[name]) return STATUS_NAME_COLORS[name];
  if (status.category && STATUS_CATEGORY_COLORS[status.category]) return STATUS_CATEGORY_COLORS[status.category];
  return status.color || '#64748B';
}

const FALLBACK_ISSUE_STATUS: IssueStatusShape = {
  id: '_unknown',
  name: '—',
  color: '#94a3b8',
  category: 'todo',
};

/** Use when rendering issue rows — missing `status` used to crash the space/issues views. */
export function getIssueStatus(issue: { status?: IssueStatusShape | null }): IssueStatusShape {
  const s = issue.status;
  if (s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.color === 'string') {
    return { ...s, color: resolveStatusColor(s) };
  }
  return FALLBACK_ISSUE_STATUS;
}

/**
 * Effective display status -- prefers the ticket's per-department
 * dept_statuses snapshot over the global statusId-derived status when that
 * snapshot holds a custom queue status (id starts with "qst_") or a virtual
 * placeholder ("Waiting for X", id === '' with a name). The issue detail page
 * has always shown this per-dept value; list views that only read
 * issue.status showed a different, stale status for the same ticket (e.g.
 * "In Progress" in a list vs "Waiting for Migration" on the ticket itself)
 * whenever a queue-only status hadn't been mirrored back to the real
 * statusId column. Use this instead of getIssueStatus anywhere a ticket
 * carries dept_statuses/current_department, so every view agrees.
 */
export function getEffectiveIssueStatus(issue: {
  status?: IssueStatusShape | null;
  dept_statuses?: Record<string, any> | null;
  current_department?: string | null;
}, viewDept?: string | null): IssueStatusShape {
  const rawDeptStatuses = issue.dept_statuses || {};
  // viewDept lets a caller ask "what did this status look like while the
  // ticket sat in THIS specific department" instead of always reading its
  // current one -- e.g. the Filters page showing a Queue: X result for a
  // ticket that's since moved to department Y. Without this, a row's
  // Assignee column (already fixed to show X's own historical snapshot)
  // and its Status column right next to it could silently represent two
  // different departments with no indication why they disagree. Defaults
  // to current_department, so every other caller's behavior is unchanged.
  const currentDept = viewDept || issue.current_department;
  const deptQueueSt = currentDept ? rawDeptStatuses[currentDept] : null;
  // A "Routed to X"/"Waiting for X" queue status is a record of an OUTGOING
  // handoff -- valid while the ticket is still actively out being worked
  // elsewhere, but stale once it's reached a genuinely final resolution.
  // Without this, a department that routed an open ticket away and never
  // touched it again kept showing "Routed to Dev" forever in its own queue
  // view, even after Dev (or wherever it ended up) actually resolved it --
  // so the routing department's own view never reflected the ticket's real
  // outcome. Once the ticket's actual current status is done, fall through
  // to that live status instead of the frozen routing label; this doesn't
  // change worked-on credit/counts anywhere, only what status this display
  // helper shows.
  const isStaleRoutingLabel = deptQueueSt
    && typeof deptQueueSt.id === 'string'
    && deptQueueSt.id.startsWith('qst_')
    && /^(?:waiting\s+for|routed\s+to)\s+/i.test(String(deptQueueSt.name || ''))
    && issue.status?.category === 'done';
  if (!isStaleRoutingLabel && deptQueueSt && typeof deptQueueSt.id === 'string' && (deptQueueSt.id.startsWith('qst_') || (deptQueueSt.id === '' && deptQueueSt.name))) {
    return { ...deptQueueSt, color: resolveStatusColor(deptQueueSt) };
  }
  return getIssueStatus(issue);
}

// Distinct, readable palette for department/queue badges — picked so no two adjacent
// hues clash and everything stays legible on a light chip background.
const DEPT_COLOR_PALETTE = [
  '#6366F1', '#F59E0B', '#10B981', '#EF4444', '#8B5CF6',
  '#06B6D4', '#EC4899', '#14B8A6', '#F97316', '#0EA5E9',
];

/** Deterministic color for a department/queue name — same name always gets the same color. */
export function getDeptColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return DEPT_COLOR_PALETTE[Math.abs(hash) % DEPT_COLOR_PALETTE.length];
}

// Distinct palette for person avatars — separate from DEPT_COLOR_PALETTE so a
// person's color and a department badge's color never get visually confused
// for the same kind of thing.
const AVATAR_COLOR_PALETTE = [
  '#2563EB', '#059669', '#7C3AED', '#DC2626', '#D97706',
  '#0D9488', '#DB2777', '#4F46E5', '#65A30D', '#0891B2',
];

/**
 * Deterministic color for a person, by id (preferred) or full name — the
 * same person always gets the same color everywhere they're shown, instead
 * of a color hardcoded per FIELD (e.g. "every Assignee avatar is blue,
 * every Reporter avatar is green" regardless of who it actually is, which
 * made the same single person look like two different people depending on
 * which field was showing them). Confirmed for real: a ticket where the
 * assignee and reporter were the same person showed a blue "BS" avatar next
 * to a green "BS" avatar.
 */
export function getAvatarColor(idOrName: string | null | undefined): string {
  const key = String(idOrName || '').trim();
  if (!key) return '#64748B';
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return AVATAR_COLOR_PALETTE[Math.abs(hash) % AVATAR_COLOR_PALETTE.length];
}

export function timeAgo(date: string | undefined | null): string {
  if (!date) return '—';
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(date);
}
