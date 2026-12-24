'use client';

import React, { useEffect, useState, useRef } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store';
import { api } from '@/lib/api';
import { setVisibleInterval } from '@/lib/visible-interval';
import { parseTimeSpent, TIME_SPENT_PLACEHOLDER, TIME_SPENT_HINT, todayLocalDate, workDateToIso, formatWorklogWhen } from '@/lib/time-spent';
import { typeIcons, formatDate, formatDateTime, formatJiraDateTime, timeAgo, getInitials, getEffectiveIssueStatus, resolveStatusColor, getDeptColor, getAvatarColor, buildMentionHtml } from '@/lib/utils';
import StatusBadge from '@/components/ui/StatusBadge';
import { trackRecentItem } from '@/lib/recent-items';
import { PriorityIcon, getPriorityMeta, getSelectablePriorities } from '@/components/ui/PriorityIcon';
import RichTextEditor from '@/components/ui/RichTextEditor';
import CommentReactions from '@/components/ui/CommentReactions';
import PriorityDropdown from '@/components/ui/PriorityDropdown';
import IssueTypeIcon, { TYPE_META } from '@/components/ui/IssueTypeIcon';
import { INFRA_ISSUE_TYPES, TICKET_CATEGORIES } from '@/components/issues/CreateIssueModal';
import { isSanityCategory } from '@/lib/ticket-categories';
import { sanitizeForDisplay } from '@/lib/kb-sanitize';

// Every stored rich-text value (description, comments, root cause, fix
// description) is cleaned in the browser right before it is shown, whatever
// wrote it (the editor, inbound email, Jira import). The server cleans on
// save too; this is the second layer.
const TICKET_HTML = { ticket: true } as const;

// RichTextEditor's own paste/insertImage upload placeholders use
// id="up-<random>" client-side (see insertImage / extractEmbeddedImages in
// src/components/ui/RichTextEditor.tsx) while the upload is in flight --
// matches a field's raw HTML still carrying an unresolved placeholder
// (either an upload still running, or one that silently never completed)
// as a last-resort check alongside the isUploading* flags before saving.
// Also matches the plain <span>...Uploading...</span> shape with no id at
// all: the backend's save-time sanitizer strips the id attribute (confirmed
// via check-placeholder-raw.mjs), so a row that somehow already lost its id
// client-side before this check runs would otherwise slip through. Confirmed
// for real on CF-34455 (comments) and CF-29904/CF-34252 (descriptions): this
// exact class of bug saved a frozen "Uploading pasted image…" placeholder
// instead of the real image, across every one of these save paths --
// comment, reply, description, and the Root Cause / Fix Description custom
// fields.
const HAS_PENDING_UPLOAD_PLACEHOLDER = /id="up-[a-z0-9]+"|<span[^>]*>Uploading[^<]*<\/span>/i;

// What a reader sees in a description: its text plus its images and links.
// Opening the editor and saving without touching anything can still change
// the markup, so Save compares this instead -- an unchanged description is
// not saved (on a resolved ticket that save used to reopen it). The server
// applies the same rule (richTextFingerprint in jira-pg-api.ts).
function visibleContentOf(html: string): string {
  const media = Array.from(html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']*)["']/gi)).map((m) => m[1]).join('|');
  const text = html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|td|th|blockquote|pre)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;| /gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/[​﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `${text}\u0000${media}`;
}

// Custom fields whose value lives in a native issue column instead of
// custom_field_values (used by both the pinned and unpinned field lists).
const NATIVE_FIELD_MAP: Record<string, string> = {
  'Customer Name': 'customerName',
  'Client Name':   'clientName',
  'Work Type':     'workType',
  'Product Type':  'productType',
  'Combination':   'combination',
  'Project Manager': 'projectManager',
};

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLS_MIME  = 'application/vnd.ms-excel';
import {
  MessageSquare, Paperclip, Link2, Clock, AlertTriangle,
  Trash2, ChevronDown, ChevronRight, User, Check, X, Plus, Search,
  MoreHorizontal, Share2, Eye, Bookmark, Zap, GitBranch,
  ExternalLink, Copy, Upload, Tag, Calendar, Target, Layers, Settings, RefreshCw, Pin, PinOff, FolderUp
} from 'lucide-react';

// Fallback status list for a department whose queue is configured (it shows up
// in custom_queues) but has no queueStatuses of its own set up yet — shows this
// minimal set instead of dumping the space's entire unscoped status list, which
// is what the dropdown showed before and is rarely what any specific queue
// actually wants. Uses the same qst_ id scheme as real custom queue statuses so
// picking one goes through the existing per-queue status storage path.
const DEFAULT_QUEUE_STATUSES = [
  { id: 'qst_default_open', name: 'Open', category: 'todo', color: '#6366F1' },
  { id: 'qst_default_inprogress', name: 'In Progress', category: 'in_progress', color: '#3B82F6' },
  { id: 'qst_default_resolved', name: 'Resolved', category: 'done', color: '#10B981' },
];

// History's comment preview shows the raw stored comment body — which is
// HTML (mentions are `<span class="mention">@Name</span>`, plus whatever
// formatting the rich text editor added) — as plain text, so it needs
// stripping down to just the readable text first or it prints the markup
// literally (e.g. `<span class="mention" data-userid="...">`).
// Minimal RFC 4180 CSV parser -- handles quoted fields, embedded commas,
// escaped ("") quotes, and both \n and \r\n line endings. Good enough for
// an inline preview table; not meant to replace a real CSV library for
// anything downstream that actually processes the data.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\r') {
      // consume, \n (if present) below closes the row
    } else if (ch === '\n') {
      row.push(field); field = ''; rows.push(row); row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}

// Friendly names for raw field keys shown in the History tab.
const HISTORY_FIELD_LABELS: Record<string, string> = {
  status: 'Status', current_department: 'Department', currentDepartment: 'Department', department: 'Department',
  assigneeId: 'Assignee', assignee: 'Assignee', assignee_id: 'Assignee', reporterId: 'Reporter', reporter: 'Reporter',
  priority: 'Priority', type: 'Type', dueDate: 'Due date', due_date: 'Due date', summary: 'Summary',
  description: 'Description', labels: 'Labels', rootCause: 'Root cause', fixDescription: 'Fix description',
  productType: 'Product type', customerName: 'Customer name', clientName: 'Client name',
  projectManager: 'Project manager', ticketCategory: 'Ticket category', combination: 'Combination',
  parentKey: 'Parent', sanityBugType: 'Sanity bug type', attachment: 'Attachment', link: 'Link',
};
function historyFieldLabel(field?: string | null): string {
  if (!field) return '';
  if (HISTORY_FIELD_LABELS[field]) return HISTORY_FIELD_LABELS[field];
  const words = field.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function stripHtmlToText(html: string): string {
  if (typeof document === 'undefined') return html.replace(/<[^>]*>/g, '');
  // DOMParser builds an inert document: unlike innerHTML on an element of
  // the live page, nothing in it loads or runs (no <img onerror>).
  return new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
}

// Used by the History tab's "SLA Breached" badge to show how far past the
// SLA's own due time a resolution landed, e.g. "2h 14m". Mirrors SlaPanel's
// own fmtOverdue, but that one is scoped inside SlaPanel and always appends
// "overdue" -- this is a bare duration the caller composes its own label
// around ("Breached by …").
function fmtSlaOverBy(ms: number): string {
  const totalMins = Math.max(0, Math.round(Math.abs(ms) / 60000));
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return '<1m';
}

// The History tab's "SLA Breached by Xh Ym — Dept" badge (attached to the
// status-change-to-Resolved entry, since that's the action that actually
// landed late) used to show only a duration and department, no name --
// reading as if the breach itself happened at resolve time, under whoever
// resolved it. The real breach moment and real assignee are already
// recorded, separately, in the "SLA breached — <Dept> (<Name>)" History
// entry this department's own clock wrote the instant it ran out (see
// runMonitorAgentScan in jira-pg-api.ts) -- same source of truth the SLA
// panel's own breachedByName already uses. Pull that name in here too so
// the badge reads "who it was actually breached by", not nothing.
function getBreachedByName(activity: any[] | undefined, dept: string | null): string | null {
  if (!Array.isArray(activity) || !dept) return null;
  const deptKey = dept.trim().toLowerCase();
  let earliest: { at: number; name: string | null } | null = null;
  for (const a of activity) {
    if (a.field !== 'sla' || typeof a.newValue !== 'string') continue;
    const m = a.newValue.match(/^SLA breached — (.*?)(?: \((.*)\))?$/);
    if (!m || m[1].trim().toLowerCase() !== deptKey) continue;
    const at = new Date(a.createdAt).getTime();
    if (!earliest || at < earliest.at) earliest = { at, name: m[2] || null };
  }
  return earliest?.name || null;
}

// A bare URL typed as plain text (e.g. "Server - https://qarelease...") only
// ever got auto-linked when the whole description/comment had literally no
// HTML tags at all — but content saved from the rich text editor always has
// at least a <p> wrapper, so that plain-text-only check almost never actually
// matched for real tickets, leaving typed URLs unclickable. Walk the HTML's
// text nodes (skipping ones already inside a link or a code block, so an
// existing <a> never gets double-wrapped and a URL shown as code stays as
// code) and wrap any bare URL found in one with a real <a> tag.
const URL_TEST_RE = /https?:\/\/[^\s<>"')\]]+/;
const URL_REPLACE_RE = /(https?:\/\/[^\s<>"')\]]+)/g;
function linkifyHtml(html: string): string {
  // Cleaned first: setting innerHTML below, even on a detached element,
  // would load images and fire handlers like onerror in the raw HTML.
  const safe = sanitizeForDisplay(html || '', TICKET_HTML);
  if (typeof document === 'undefined' || !safe) return safe;
  const container = document.createElement('div');
  container.innerHTML = safe;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    if (text.parentElement?.closest('a, code, pre')) continue;
    if (URL_TEST_RE.test(text.textContent || '')) targets.push(text);
  }
  for (const textNode of targets) {
    const text = textNode.textContent || '';
    const frag = document.createDocumentFragment();
    let lastIndex = 0;
    for (const match of text.matchAll(URL_REPLACE_RE)) {
      const url = match[0];
      const offset = match.index ?? 0;
      frag.appendChild(document.createTextNode(text.slice(lastIndex, offset)));
      const clean = url.replace(/[.,;!?]+$/, '');
      const a = document.createElement('a');
      a.href = clean;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.color = '#2563eb';
      a.style.textDecoration = 'underline';
      a.textContent = clean;
      frag.appendChild(a);
      lastIndex = offset + url.length;
    }
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
    textNode.replaceWith(frag);
  }
  return container.innerHTML;
}

export default function IssueDetailPage() {
  const params = useParams();
  // Normalize key: strip Jira sub-issue colon suffix (e.g. L2B-12718:1 → L2B-12718)
  const rawKey = (params.issueKey as string).toUpperCase();
  const issueKey = rawKey.includes(':') ? rawKey.split(':')[0] : rawKey;
  const { currentIssue, currentIssueError, loadIssue, user, spaces, disabledPriorities } = useStore(
    useShallow((s) => ({
      currentIssue: s.currentIssue,
      currentIssueError: s.currentIssueError,
      loadIssue: s.loadIssue,
      user: s.user,
      spaces: s.spaces,
      disabledPriorities: s.disabledPriorities,
    })),
  );
  const selectablePriorities = getSelectablePriorities(disabledPriorities);
  // Project Manager's option list used to be a hand-maintained hardcoded
  // name array here (5 separate copies) that drifted from who actually
  // holds the migration_manager role in User Management. Fetched live
  // instead -- see api.getProjectManagerOptions().
  const [projectManagerOptions, setProjectManagerOptions] = useState<string[]>(['Others']);
  useEffect(() => { api.getProjectManagerOptions().then(setProjectManagerOptions).catch(() => {}); }, []);

  const [commentText, setCommentText] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentText, setEditingCommentText] = useState('');
  const [submittingEditComment, setSubmittingEditComment] = useState(false);
  const [editCommentError, setEditCommentError] = useState('');
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  // Attachment uploads insert a placeholder chip that only gets swapped for the
  // real image/link once the upload resolves — saving while one is still pending
  // bakes that inert placeholder into the stored content permanently (clicking it
  // does nothing since it was never a real link). Gate each Save button on this.
  const [isUploadingComment, setIsUploadingComment] = useState(false);
  const [isUploadingDescription, setIsUploadingDescription] = useState(false);
  const [isUploadingEditComment, setIsUploadingEditComment] = useState(false);
  // Root Cause / Fix Description were plain <textarea> fields with no image
  // paste/upload support at all -- switched to the same RichTextEditor used
  // for Description/comments (which handles image paste/drag-drop/upload),
  // by request. Shared between both fields since only one is ever being
  // edited at a time (editingCustomField is a single value).
  const [isUploadingCustomField, setIsUploadingCustomField] = useState(false);
  // Root Cause/Fix Description Save buttons were only disabled during an
  // in-progress IMAGE upload (isUploadingCustomField), never during the
  // save request itself -- a rapid double-click (or an impatient repeat
  // click while the first save+reload round-trip was still in flight,
  // with nothing visibly confirming it had started) could fire several
  // independent PATCH requests for the identical content, each one
  // triggering its own "Updated by X" notification email. Confirmed for
  // real on CF-33692: root cause saved 3 times with the identical value
  // within 2.4 seconds, and the ticket's assignee got ~18-27 duplicate
  // "Updated by Pragati Pandey" emails in two short bursts.
  const [savingCustomField, setSavingCustomField] = useState(false);
  // Inline reply box -- opens directly under the comment being replied to
  // (matching Jira's own placement) instead of jumping to the main composer
  // at the top, which put the reply nowhere near the comment it referenced
  // in a list of any real length.
  const [replyingToCommentId, setReplyingToCommentId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);
  const [isUploadingReply, setIsUploadingReply] = useState(false);
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);
  const [showAssigneeDropdown, setShowAssigneeDropdown] = useState(false);
  const [assigneeSearch, setAssigneeSearch] = useState('');
  const [showReporterDropdown, setShowReporterDropdown] = useState(false);
  const [reporterSearch, setReporterSearch] = useState('');
  const [showTypeDropdown, setShowTypeDropdown] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [spaceStatuses, setSpaceStatuses] = useState<any[]>([]);
  const [workflowTransitions, setWorkflowTransitions] = useState<any[]>([]);
  const [spaceMembers, setSpaceMembers] = useState<any[]>([]);
  // Whether the SIGNED-IN viewer is a genuine member of the ticket's
  // CURRENT department's own queue -- set alongside matchedQueue below,
  // whichever path resolves it (cache or live API). Used to make the
  // historical-dept-view swap (isHistoricalDeptViewForAssignee) apply only
  // to someone viewing from OUTSIDE the ticket's current queue (e.g. a Dev
  // person opening a link from before it moved on) -- a genuine CURRENT
  // queue member should never see another department's banner/assignee no
  // matter what stale ?viewDept= a link they clicked happens to carry.
  // Confirmed for real: Bhuvana (a real QA member) opened CF-34455 (now
  // sitting in QA) via a link still carrying viewDept=Dev from before the
  // handoff, and saw "Showing Dev's own assignee" instead of being treated
  // as the QA-queue member she actually is. null = not yet resolved.
  const [isCurrentDeptQueueMember, setIsCurrentDeptQueueMember] = useState<boolean | null>(null);
  // A per-queue admin (q.adminIds, set in that queue's own People & Access
  // tab) for whichever department currently holds this ticket -- can
  // delete it without needing the site-wide admin role. By explicit
  // request. Resolved alongside isCurrentDeptQueueMember above, same data.
  const [isCurrentDeptQueueAdmin, setIsCurrentDeptQueueAdmin] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'comments' | 'history'>('comments');
  // Single combined work log against the whole ticket, matching real Jira --
  // department is still recorded on each entry (backend requires it) but is
  // derived from the ticket's current department rather than picked by the user.
  const [worklogs, setWorklogs] = useState<any[]>([]);
  const [worklogFormOpen, setWorklogFormOpen] = useState(false);
  const [worklogHours, setWorklogHours] = useState('');
  const [worklogDesc, setWorklogDesc] = useState('');
  const [worklogDate, setWorklogDate] = useState(() => todayLocalDate());
  const [worklogSubmitting, setWorklogSubmitting] = useState(false);
  const [worklogError, setWorklogError] = useState('');
  const [detailsExpanded, setDetailsExpanded] = useState(true);
  const [slaExpanded, setSlaExpanded] = useState(true);
  const [worklogExpanded, setWorklogExpanded] = useState(true);
  // Wider default (was 280 -- cramped enough that Priority/Due Date/Product
  // Type/etc. values wrapped awkwardly) and persisted across tickets/reloads
  // via localStorage -- previously this reset to the default every single
  // page load, so the sidebar's width looked inconsistent from one ticket
  // view to the next depending on whether it happened to still be dragged
  // wide from earlier in the same session.
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === 'undefined') return 380;
    const saved = Number(localStorage.getItem('issueSidebarWidth'));
    return saved >= 200 && saved <= 500 ? saved : 380;
  });
  const latestSidebarWidthRef = useRef(sidebarWidth);
  const [watching, setWatching] = useState(false);
  const [watchCount, setWatchCount] = useState(0);
  const isDragging = useRef(false);
  const dragStartX = useRef(0);
  const dragStartWidth = useRef(0);
  const knownCommentIds = useRef<Set<string>>(new Set());
  // Mirrors of in-progress-edit state for the live-update poll below -- read
  // at poll-tick time via a ref (not the effect's own dependency array) so
  // typing a comment or editing a field doesn't tear down and recreate the
  // interval on every keystroke.
  const editingCustomFieldRef = useRef<string | null>(null);
  const commentTextRef = useRef('');
  // Set while a status/assignee/etc change's optimistic-update-then-refetch
  // cycle is in flight (see handleUpdate) -- the live-update poll firing
  // during that window could fetch a version of the ticket from BETWEEN the
  // optimistic local update and the real PATCH actually landing, briefly
  // showing the old value again right after the new one appeared (the
  // "shaking" report: change a status, watch it flicker back before settling).
  const pendingUpdateRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [showSubtaskModal, setShowSubtaskModal] = useState(false);
  const [subtaskSummary, setSubtaskSummary] = useState('');
  const [subtaskType, setSubtaskType] = useState('subtask');
  const [subtaskPriority, setSubtaskPriority] = useState('medium');
  const [subtaskAssigneeId, setSubtaskAssigneeId] = useState<string | null>(null);
  const [subtaskSaving, setSubtaskSaving] = useState(false);
  const [subtaskPriorityOpen, setSubtaskPriorityOpen] = useState(false);
  const [subtaskError, setSubtaskError] = useState('');

  // Inline replacements for native alert()/confirm()/prompt() on this page.
  // pageMsg is a short bar under the top bar (auto-clears).
  const [pageMsg, setPageMsg] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const pageMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showPageMsg = (text: string, tone: 'error' | 'info' = 'error') => {
    if (pageMsgTimerRef.current) clearTimeout(pageMsgTimerRef.current);
    setPageMsg({ text, tone });
    pageMsgTimerRef.current = setTimeout(() => setPageMsg(null), 8000);
  };
  const [replyError, setReplyError] = useState('');
  const [commentError, setCommentError] = useState('');
  const [descriptionError, setDescriptionError] = useState('');
  const [customFieldSaveError, setCustomFieldSaveError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [attachUploadError, setAttachUploadError] = useState('');
  const [commentDeleteError, setCommentDeleteError] = useState<{ id: string; msg: string } | null>(null);
  const [deletingCommentBusy, setDeletingCommentBusy] = useState(false);
  const [pendingUnlinkId, setPendingUnlinkId] = useState<string | null>(null);
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);
  const [linkError, setLinkError] = useState('');
  const [linkSearchDone, setLinkSearchDone] = useState(false);
  const [pendingWorklogDeleteId, setPendingWorklogDeleteId] = useState<string | null>(null);
  const [worklogDeleteError, setWorklogDeleteError] = useState('');
  // SLA waiver: inline reason input (waive) or confirm (remove) instead of prompt()/confirm().
  const [slaWaiverPending, setSlaWaiverPending] = useState<{ policyId: string; waive: boolean } | null>(null);
  const [slaWaiverReason, setSlaWaiverReason] = useState('');
  const [slaWaiverError, setSlaWaiverError] = useState('');

  // Sanity tickets: every subtask is a sanity bug and must say whether it
  // blocks QA's testing (Blocker pauses the parent's Sanity QA clock).
  const [subtaskBugType, setSubtaskBugType] = useState<'' | 'blocker' | 'non_blocker'>('');
  const parentIsSanity = !!currentIssue && !(currentIssue as any).parentKey
    && isSanityCategory((currentIssue as any).ticketCategory);

  const handleCreateSubtask = async () => {
    if (subtaskSaving) return;
    if (!subtaskSummary.trim() || !currentIssue) return;
    if (parentIsSanity && !subtaskBugType) {
      setSubtaskError('Choose a Sanity Bug Type (Blocker or Non-Blocker) for this subtask.');
      return;
    }
    setSubtaskError('');
    setSubtaskSaving(true);
    try {
      await api.createIssue({
        summary: subtaskSummary.trim(),
        type: subtaskType,
        priority: subtaskPriority,
        parentKey: currentIssue.key,          // link to parent
        // Use spaceKey from issue, fallback to extracting prefix from issue key (e.g. "SOPS" from "SOPS-82")
        spaceKey: currentIssue.spaceKey || currentIssue.key.split('-').slice(0, -1).join('-'),
        assigneeId: subtaskAssigneeId || undefined,
        // inherit from parent
        description: currentIssue.description || undefined,
        labels: currentIssue.labels || [],
        productType: (currentIssue as any).productType || undefined,
        combination: (currentIssue as any).combination || undefined,
        customerName: (currentIssue as any).customerName || undefined,
        clientName: (currentIssue as any).clientName || undefined,
        projectManager: (currentIssue as any).projectManager || undefined,
        ticketCategory: (currentIssue as any).ticketCategory || undefined,
        // Without this, the subtask never got a current_department at all, so it
        // fell back to the space's generic "To Do" status instead of the parent's
        // queue's own Open status (and wouldn't show up in that queue's lists).
        department: (currentIssue as any).current_department || undefined,
        ...(parentIsSanity ? { sanityBugType: subtaskBugType } : {}),
      });
      setShowSubtaskModal(false);
      setSubtaskSummary('');
      setSubtaskBugType('');
      setSubtaskType('subtask');
      setSubtaskPriority('medium');
      setSubtaskAssigneeId(null);
      await loadIssue(issueKey);
    } catch (err: any) {
      console.error('Create subtask failed:', err);
      setSubtaskError('Subtask not created: ' + (err?.message || 'Unknown error'));
    }
    finally { setSubtaskSaving(false); }
  };

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkType, setLinkType]         = useState('blocks');
  const [linkTarget, setLinkTarget]     = useState('');
  const [linkSaving, setLinkSaving]     = useState(false);
  const [linkSearchResults, setLinkSearchResults] = useState<any[]>([]);
  const [linkSearching, setLinkSearching] = useState(false);
  const [showLinkDropdown, setShowLinkDropdown] = useState(false);
  const linkSearchRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedLink, setCopiedLink]     = useState(false);
  const [customFields, setCustomFields] = useState<any[]>([]);
  const [mandatoryModal, setMandatoryModal] = useState<{ missingFields: string[]; pendingStatusId?: string; context: 'resolve' | 'department' } | null>(null);
  // Blocks an In Progress -> "Routed to X"/"Waiting for X" handoff until at
  // least one worklog entry exists for the department handing it off -- by
  // explicit request, applies to every department/queue alike (Migration,
  // Dev, Infra, QA, ...), not just the Dev/Migration-only resolve-time
  // worklog check getMissingCoreFields already does. The backend enforces
  // this authoritatively too (see its own comment on the PATCH handler); this
  // modal exists so the user gets a clear "log work to continue" prompt
  // instead of a generic alert() after a rejected request.
  const [worklogRequiredModal, setWorklogRequiredModal] = useState<{ pendingStatusId: string } | null>(null);
  // Remembers that a worklog was already logged for THIS pending resolve
  // attempt (keyed by the target statusId) so that when it's blocked again
  // right after by the mandatory Root Cause/Fix Description fields modal,
  // retrying the same resolve once those are filled in doesn't ask for a
  // second, redundant worklog entry -- confirmed for real: without this, the
  // gate fired again on the retry since it has no memory of the worklog just
  // logged a moment earlier for the exact same attempt. Cleared the moment
  // the transition actually commits (see the two commit sites below), so a
  // genuinely later status change (e.g. reopen then resolve again) still
  // correctly requires its own fresh worklog.
  const worklogSatisfiedStatusIdRef = useRef<string | null>(null);
  const [worklogGateHours, setWorklogGateHours] = useState('');
  const [worklogGateDesc, setWorklogGateDesc] = useState('');
  const [worklogGateDate, setWorklogGateDate] = useState(() => todayLocalDate());
  const [worklogGateSubmitting, setWorklogGateSubmitting] = useState(false);
  const [worklogGateError, setWorklogGateError] = useState('');
  const [deptBlockModal, setDeptBlockModal] = useState(false);
  const [pendingDeptChange, setPendingDeptChange] = useState<{ dept: { name: string; boardKey: string }; execute: () => void } | null>(null);
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string>>({});
  const [editingCustomField, setEditingCustomField] = useState<string | null>(null);
  const [customFieldEditValue, setCustomFieldEditValue] = useState('');
  // Search box for multiselect custom fields (Combination has 70+ options,
  // Client Name has 90+) — reset whenever a different field opens for editing.
  const [customFieldSearch, setCustomFieldSearch] = useState('');
  useEffect(() => { setCustomFieldSearch(''); setCustomFieldSaveError(''); }, [editingCustomField]);
  // "Other" mode for select-type custom fields that opt in via allowOther
  // (currently just Infra Issue Type) -- tracked separately from
  // customFieldEditValue so the <select> can show "Other" selected while
  // the actual value being typed doesn't match any real option.
  const [customFieldOtherMode, setCustomFieldOtherMode] = useState(false);
  const [pinnedFields, setPinnedFields] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('jira_pinned_fields') || '[]'); }
    catch { return []; }
  });
  const togglePin = (key: string) => {
    setPinnedFields(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key];
      localStorage.setItem('jira_pinned_fields', JSON.stringify(next));
      return next;
    });
  };

  // @mention state
  const [mentionOpen,  setMentionOpen]  = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionIdx,   setMentionIdx]   = useState(0);
  const [mentionStart, setMentionStart] = useState(0); // cursor position of '@'
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleCopyLink = () => {
    navigator.clipboard.writeText(window.location.href).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    });
  };

  // Returns all members as flat user objects
  const allMembers = spaceMembers.map((m: any) => m.user || m);

  // Filter members by what's typed after @
  const mentionMatches = mentionOpen
    ? allMembers.filter(m => {
        const full = `${m.firstName} ${m.lastName}`.toLowerCase();
        return full.includes(mentionQuery.toLowerCase());
      })
    : [];

  const handleCommentChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val  = e.target.value;
    const pos  = e.target.selectionStart ?? 0;
    setCommentText(val);

    // Find the '@' token before the cursor (no spaces allowed inside)
    const textBefore = val.slice(0, pos);
    const match = textBefore.match(/@([^\s@]*)$/);
    if (match) {
      setMentionOpen(true);
      setMentionQuery(match[1]);
      setMentionStart(pos - match[0].length); // position of '@'
      setMentionIdx(0);
    } else {
      setMentionOpen(false);
    }
  };

  const insertMention = (member: any) => {
    const name   = `${member.firstName} ${member.lastName}`;
    const before = commentText.slice(0, mentionStart);
    const after  = commentText.slice(textareaRef.current?.selectionStart ?? mentionStart + mentionQuery.length + 1);
    const next   = `${before}@${name} ${after}`;
    setCommentText(next);
    setMentionOpen(false);
    // restore focus & move cursor after inserted mention
    setTimeout(() => {
      if (textareaRef.current) {
        const newPos = before.length + name.length + 2; // +2 for '@ '
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(newPos, newPos);
      }
    }, 0);
  };

  const handleCommentKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mentionOpen || mentionMatches.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setMentionIdx(i => (i + 1) % mentionMatches.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMentionIdx(i => (i - 1 + mentionMatches.length) % mentionMatches.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      insertMention(mentionMatches[mentionIdx]);
    } else if (e.key === 'Escape') {
      setMentionOpen(false);
    }
  };

  // Auto-link plain-text URLs → clickable <a> tags
  const autoLinkText = (text: string) =>
    text.replace(/(https?:\/\/[^\s<>"')\]]+)/gi, url =>
      `<a href="${url.replace(/[.,;!?]+$/, '')}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;">${url.replace(/[.,;!?]+$/, '')}</a>`
    );

  // Render comment body — HTML if it contains tags, else plain text with @mentions + auto-links
  const renderCommentBody = (body: string) => {
    if (/<[a-z][\s\S]*>/i.test(body)) {
      // HTML content — render directly, intercept all link clicks to force new tab
      return <div
        className="rich-html-content text-[14px] text-[#172B4D] leading-relaxed break-words [&_*]:![float:none] [&_img]:max-w-full [&_img]:rounded-md [&_img]:my-1 [&_a]:text-blue-600 [&_a]:underline [&_a]:cursor-pointer [&_a]:hover:text-blue-800 [&_code]:bg-slate-100 [&_code]:!text-slate-800 [&_code]:rounded [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
        dangerouslySetInnerHTML={{ __html: linkifyHtml(body) }}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.tagName === 'IMG') {
            const src = (target as HTMLImageElement).src;
            if (src) setLightboxSrc(src);
            return;
          }
          const anchor = target.closest('a') as HTMLAnchorElement | null;
          if (anchor) {
            e.preventDefault();
            const href = anchor.getAttribute('href');
            if (href && href !== '#') {
              const filename = anchor.getAttribute('data-filename');
              if (filename) openFilePreview(href, filename);
              else window.open(href, '_blank', 'noopener,noreferrer');
            }
          }
        }}
      />;
    }
    // Plain text — auto-link URLs and highlight @mentions
    const linked = autoLinkText(body);
    const parts = linked.split(/(@\w[\w ]*)/g);
    return <p className="text-[14px] text-[#172B4D] whitespace-pre-wrap break-words leading-relaxed">{parts.map((part, i) =>
      part.startsWith('@') ? (
        <span key={i} className="text-indigo-600 font-semibold bg-indigo-50 rounded px-0.5">{part}</span>
      ) : <span key={i} dangerouslySetInnerHTML={{ __html: part }} />
    )}</p>;
  };
  const router = useRouter();
  const searchParams = useSearchParams();
  const cameFromList = searchParams?.get('ref') === 'filters';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [uploadingAttachCount, setUploadingAttachCount] = useState(0);

  const [issueLoadDone, setIssueLoadDone] = useState(false);

  useEffect(() => {
    setIssueLoadDone(false);
    // loadIssue itself now handles seeding from cache (instant, if this
    // ticket was viewed before) vs. clearing to a spinner (only when
    // switching to a DIFFERENT, never-cached ticket) -- clearing
    // currentIssue here unconditionally on every unmount used to wipe that
    // seeded data out from under it, forcing the full "Loading issue..."
    // spinner on every single ticket open, even one just viewed moments ago.
    loadIssue(issueKey).finally(() => setIssueLoadDone(true));
    // Load watch status
    api.getWatch(issueKey).then(r => { setWatching(r.watching); setWatchCount(r.count); }).catch(() => {});
    loadWorklogs();
    return () => { setIssueLoadDone(false); };
  }, [issueKey, loadIssue]);

  const loadWorklogs = () => {
    api.getWorklogs(issueKey).then((rows: any) => setWorklogs(Array.isArray(rows) ? rows : [])).catch(() => {});
  };

  const handleAddWorklog = async () => {
    setWorklogError('');
    const minutes = parseTimeSpent(worklogHours);
    if (!minutes) { setWorklogError('Enter a valid time spent, e.g. 30 (minutes) or 1h 30m.'); return; }
    setWorklogSubmitting(true);
    try {
      const savedWorklog = await api.addWorklog(issueKey, {
        department: (issue as any)?.current_department || '',
        timeSpentMinutes: minutes,
        description: worklogDesc.trim() || undefined,
        workDate: workDateToIso(worklogDate),
      });
      setWorklogHours(''); setWorklogDesc(''); setWorklogDate(todayLocalDate());
      setWorklogFormOpen(false);
      loadWorklogs();
      // Logging work on a resolved ticket reopens it server-side -- refresh
      // so the status and History show Reopen.
      if (savedWorklog?.autoReopened) loadIssue(issueKey);
    } catch (e: any) {
      setWorklogError(e?.message || 'Failed to log work. Please try again.');
    } finally {
      setWorklogSubmitting(false);
    }
  };

  // Logs the work AND then re-runs the change that triggered the gate --
  // passing skipWorklogGate=true since the worklog state array won't
  // actually reflect what was just logged until the next render (see the
  // comment on handleStatusChange's skipWorklogGate param).
  const handleWorklogGateSubmit = async () => {
    if (!worklogRequiredModal) return;
    setWorklogGateError('');
    const minutes = parseTimeSpent(worklogGateHours);
    if (!minutes) { setWorklogGateError('Enter a valid time spent, e.g. 30 (minutes) or 1h 30m.'); return; }
    setWorklogGateSubmitting(true);
    try {
      const savedWorklog = await api.addWorklog(issueKey, {
        department: (issue as any)?.current_department || '',
        timeSpentMinutes: minutes,
        description: worklogGateDesc.trim() || undefined,
        workDate: workDateToIso(worklogGateDate),
      });
      const pendingStatusId = worklogRequiredModal.pendingStatusId;
      worklogSatisfiedStatusIdRef.current = pendingStatusId;
      setWorklogGateHours(''); setWorklogGateDesc(''); setWorklogGateDate(todayLocalDate());
      setWorklogRequiredModal(null);
      const freshWorklogs = await api.getWorklogs(issueKey).catch(() => []);
      setWorklogs(Array.isArray(freshWorklogs) ? freshWorklogs : []);
      // If this worklog reopened a resolved ticket (server-side auto-reopen)
      // and the status being picked was Reopen itself, it's already there --
      // re-applying it would only log a "Reopen -> Reopen" history entry.
      const pendingTarget = spaceStatuses.find(s => s.id === pendingStatusId);
      if (savedWorklog?.autoReopened && /^re-?open(ed)?$/i.test(String(pendingTarget?.name || '').trim())) {
        await loadIssue(issueKey);
        return;
      }
      await handleStatusChange(pendingStatusId, true);
    } catch (e: any) {
      setWorklogGateError(e?.message || 'Failed to log work. Please try again.');
    } finally {
      setWorklogGateSubmitting(false);
    }
  };

  // Confirmation happens inline (pendingWorklogDeleteId) before this runs.
  const handleDeleteWorklog = async (id: string) => {
    setWorklogDeleteError('');
    try {
      await api.deleteWorklog(id);
      setPendingWorklogDeleteId(null);
      loadWorklogs();
    } catch (e: any) {
      setWorklogDeleteError(e?.message || 'Failed to delete worklog entry.');
    }
  };

  // Redirect to CF key URL if issue loaded with original Jira key. Must
  // confirm currentIssue.key actually matches the URL's issueKey before
  // redirecting -- without that check, this fires on the STALE previous
  // ticket's data too: clicking from Ticket A to Ticket B updates issueKey
  // immediately, but currentIssue is still Ticket A's (loadIssue's fetch for
  // B hasn't resolved yet) for at least one render. That render sees
  // issueKey (B's key) !== currentIssue.cfKey (A's cfKey) and was
  // redirecting straight back to Ticket A's URL -- exactly what read as
  // "opening a ticket briefly shows a different ticket's details."
  useEffect(() => {
    if (currentIssue?.cfKey && currentIssue.key === issueKey && issueKey !== currentIssue.cfKey) {
      router.replace(`/issues/${currentIssue.cfKey}`);
    }
  }, [currentIssue?.cfKey, currentIssue?.key, issueKey]);

  // Track recently viewed issue — per user so different users don't share history
  useEffect(() => {
    if (currentIssue?.key && currentIssue?.summary) {
      trackRecentItem({
        id: currentIssue.key,
        type: 'issue',
        title: currentIssue.summary,
        href: `/issues/${currentIssue.cfKey ?? currentIssue.key}`,
        spaceKey: currentIssue.spaceKey,
        issueType: currentIssue.type,
      }, user?.id);
    }
  }, [currentIssue?.key, user?.id]);

  // Status/workflow loading lives in its OWN effect, split out from the
  // members/custom-fields effect below -- it's the only one of the three
  // that actually needs to react to a department change (to recompute
  // isOriginDept and load the NEW department's own status list). Originally
  // all three lived in one effect; adding current_department to that
  // shared dependency array (to fix Resolved staying visible after an
  // in-session department change, see CF-30639) made EVERY department
  // change also re-run the members fetch and the custom-fields/SLA-sync
  // block (which does real writes via setCustomFieldValue) for no reason --
  // visible as a flicker/"shaking" on the ticket page during a status
  // change that also moves the department (e.g. "Routed to Migration").
  // Scoping this effect to just what status-loading actually depends on
  // keeps that fix without the collateral re-fetching.
  useEffect(() => {
    if (currentIssue?.spaceKey) {
      const dept = (currentIssue as any).current_department as string | undefined;
      // Only the department that actually raised this ticket -- or one
      // explicitly authorized via an admin override (resolve_override_depts,
      // see the backend's own comment) -- may resolve it (enforced
      // server-side on the PATCH handler too). Hide any done-category status
      // from the dropdown here for every other department, instead of only
      // rejecting the click after the fact. canResolveHere comes straight
      // off the issue response (GET /issues/:key), already combining the
      // origin-department check and the override list server-side so this
      // component doesn't need to re-derive either on its own.
      const isOriginDept = (currentIssue as any).canResolveHere !== false;
      // Pre-Sales-Team rule (also enforced server-side): Future Event only
      // for Demo / Technical Discussions / POC in Pre-Sales-Team. Other
      // queues holding a Pre-Sales request (e.g. Dev) get their normal
      // statuses. The ticket's current status always stays in the list so
      // the dropdown can still show it.
      const deptLower = String(dept || '').trim().toLowerCase();
      const issueTypeLower = String(currentIssue.type || '').toLowerCase();
      const deptStatusesMap: Record<string, any> = (currentIssue as any).dept_statuses || {};
      const currentDeptStatusId = Object.entries(deptStatusesMap).find(([k]) => k.toLowerCase() === deptLower)?.[1]?.id;
      const presalesAllowed = (s: any) => {
        const n = String(s?.name || '').trim().toLowerCase();
        if (s?.id && s.id === currentDeptStatusId) return true;
        if (n === 'future event' && !(deptLower === 'pre-sales-team' && ['demo', 'technical_discussion', 'poc'].includes(issueTypeLower))) return false;
        return true;
      };
      const applyStatuses = (list: any[]) => {
        const base = isOriginDept ? (list || []) : (list || []).filter((s: any) => s.category !== 'done');
        setSpaceStatuses(base.filter(presalesAllowed));
      };

      // When a ticket is routed to a department, find the dept_queue space that owns
      // the custom queue with that name, and load statuses/workflow from THAT space.
      const loadStatusesForSpace = (spaceKey: string, statusIds?: string[]) => {
        api.getSpace(spaceKey).then(space => {
          const allStatuses = space.statuses || [];
          // If queue has specific statusIds configured, filter to only those
          const filtered = statusIds?.length
            ? allStatuses.filter((s: any) => statusIds.includes(s.id))
            : allStatuses;
          applyStatuses(filtered);
          setSpaceMembers(space.members || []);
          api.request<any>(`workflows/wf_${spaceKey}/statuses`).then(wf => {
            setWorkflowTransitions(wf.transitions || space.transitions || []);
          }).catch(() => {
            setWorkflowTransitions(space.transitions || []);
          });
        }).catch(() => {});
      };

      if (dept) {
        setIsCurrentDeptQueueMember(null); // reset for the new ticket/department until re-resolved below
        setIsCurrentDeptQueueAdmin(false);
        // Resolve which space's custom queue matches this department in ONE
        // targeted request (department-queue) instead of fetching
        // all-space-keys and then firing one custom-queues/:spaceKey request
        // PER SPACE IN THE SYSTEM to find the same thing — that used to run
        // on every single ticket open, turning "open one ticket" into
        // 10-20+ parallel requests.
        (async () => {
          // Cheap first pass: localStorage cache from spaces this browser has visited —
          // shows something instantly, but must NOT be trusted as final: it goes stale
          // the moment a queue's status list changes on the server (e.g. an admin
          // configures Infra's statuses after this browser already cached Infra with
          // none). This used to `return` immediately on any match, permanently freezing
          // the dropdown on whatever was cached the first time this browser saw the
          // queue — always re-verifying against the live API below fixes that.
          let resolvedFromCache = false;
          const cachedSpaceKeys = [
            currentIssue.spaceKey,
            ...(spaces as any[]).map((s: any) => s.key).filter((k: string) => k !== currentIssue.spaceKey),
          ];
          for (const spKey of cachedSpaceKeys) {
            try {
              const stored = localStorage.getItem(`custom_queues_${spKey}`);
              if (!stored) continue;
              const queues: any[] = JSON.parse(stored);
              const matchedQueue = queues.find(q => (q.name || '').toLowerCase() === dept.toLowerCase());
              if (matchedQueue) {
                setIsCurrentDeptQueueMember(!!user?.id && Array.isArray(matchedQueue.memberIds) && matchedQueue.memberIds.includes(user.id));
                setIsCurrentDeptQueueAdmin(!!user?.id && Array.isArray(matchedQueue.adminIds) && matchedQueue.adminIds.includes(user.id));
                const qSt = matchedQueue.queueStatuses;
                const qTr = matchedQueue.queueTransitions;
                if (qSt?.length) {
                  applyStatuses(qSt);
                  setWorkflowTransitions((qTr || []).map((t: any) => ({
                    fromStatusId: t.fromStatusId ?? t.from,
                    toStatusId: t.toStatusId ?? t.to,
                  })));
                } else if (matchedQueue.statusIds?.length) {
                  const effectiveKey = matchedQueue.workflowSpaceKey || spKey;
                  loadStatusesForSpace(effectiveKey, matchedQueue.statusIds);
                } else {
                  applyStatuses(DEFAULT_QUEUE_STATUSES);
                  setWorkflowTransitions([]);
                }
                resolvedFromCache = true;
                break;
              }
            } catch {}
          }

          // Always verify against the live API and correct the display if the cached
          // snapshot was stale — also refreshes the cache for next time.
          try {
            const result = await api.request<{ spaceKey: string | null; queue: any }>(
              `department-queue?dept=${encodeURIComponent(dept)}&spaceKey=${encodeURIComponent(currentIssue.spaceKey)}`
            );
            const matchedQueue = result?.queue;
            const spKey = result?.spaceKey;
            if (matchedQueue && spKey) {
              setIsCurrentDeptQueueMember(!!user?.id && Array.isArray(matchedQueue.memberIds) && matchedQueue.memberIds.includes(user.id));
              setIsCurrentDeptQueueAdmin(!!user?.id && Array.isArray(matchedQueue.adminIds) && matchedQueue.adminIds.includes(user.id));
              try {
                const existing: any[] = JSON.parse(localStorage.getItem(`custom_queues_${spKey}`) || '[]');
                const others = existing.filter((q: any) => q.id !== matchedQueue.id);
                localStorage.setItem(`custom_queues_${spKey}`, JSON.stringify([...others, matchedQueue]));
              } catch {}
              const qSt = matchedQueue.queueStatuses;
              const qTr = matchedQueue.queueTransitions;
              if (qSt?.length) {
                applyStatuses(qSt);
                setWorkflowTransitions((qTr || []).map((t: any) => ({
                  fromStatusId: t.fromStatusId ?? t.from,
                  toStatusId: t.toStatusId ?? t.to,
                })));
                return;
              }
              if (matchedQueue.statusIds?.length) {
                const effectiveKey = matchedQueue.workflowSpaceKey || spKey;
                loadStatusesForSpace(effectiveKey, matchedQueue.statusIds);
                return;
              }
              applyStatuses(DEFAULT_QUEUE_STATUSES);
              setWorkflowTransitions([]);
              return;
            }
          } catch {}
          if (!resolvedFromCache) loadStatusesForSpace(currentIssue.spaceKey);
        })();
      } else {
        setIsCurrentDeptQueueMember(null);
        setIsCurrentDeptQueueAdmin(false);
        loadStatusesForSpace(currentIssue.spaceKey);
      }
    }
  }, [currentIssue?.spaceKey, currentIssue?.id, spaces, (currentIssue as any)?.current_department, (currentIssue as any)?.canResolveHere, user?.id, currentIssue?.type, (currentIssue as any)?.originDepartment]);

  useEffect(() => {
    // Always load members from the issue's own space (not the workflow space which may differ)
    if (currentIssue?.spaceKey) {
      api.getSpace(currentIssue.spaceKey).then((sp: any) => {
        if (sp?.members?.length) setSpaceMembers(sp.members);
      }).catch(() => {});
    }

    if (currentIssue?.spaceId && currentIssue?.id) {
      // Load custom fields for this space — also include any that were auto-copied by automation
      Promise.all([
        api.getCustomFields(),
        api.getCustomFieldValues(currentIssue.id).catch(() => [] as any[]),
      ]).then(([fields, vals]: [any[], any[]]) => {
        // Build set of field ids that have a stored value on this issue
        const fieldIdsWithValues = new Set(
          (vals || []).map((v: any) => v.fieldId || v.id).filter(Boolean)
        );
        // Read migratedFieldConfig from localStorage to check board assignments
        // for fields like Product Type, Combination that may only be in localStorage
        let migratedCfg: Record<string, { spaceIds: string[] }> = {};
        try { migratedCfg = JSON.parse(localStorage.getItem('migrated_field_config') || '{}'); } catch {}

        const NATIVE_COLS: Record<string, string> = {
          'Customer Name': 'customerName', 'Client Name': 'clientName',
          'Work Type': 'workType', 'Product Type': 'productType',
          'Combination': 'combination', 'Project Manager': 'projectManager',
        };
        const HIDDEN_FIELDS = new Set(['Sprint', 'Story Points', 'Labels']);
        const applicable = fields.filter((f: any) => {
          if (f.isDeleted) return false;
          if (HIDDEN_FIELDS.has(f.name)) return false;
          // Never show built-in system fields here — they have their own dedicated rows
          if (f.source === 'system') return false;
          const ids: string[] = Array.isArray(f.spaceIds) ? f.spaceIds : [];
          // Check migratedFieldConfig localStorage assignment for this field by name
          const migratedIds: string[] = migratedCfg[f.name]?.spaceIds || [];
          // Also show if the issue already has a native column value for this field
          const nativeCol = NATIVE_COLS[f.name];
          const hasNativeValue = nativeCol ? !!((currentIssue as any)[nativeCol]) : false;
          // Show if: assigned to this space (DB or localStorage config) OR has a stored value OR has a native value
          return ids.includes(currentIssue.spaceId) || migratedIds.includes(currentIssue.spaceId) || fieldIdsWithValues.has(f.id) || fieldIdsWithValues.has(`cf_${f.id}`) || hasNativeValue;
        });
        setCustomFields(applicable);
      }).catch(() => {});
      // Load current values, then sync SLA breach status into custom fields.
      // This used to also re-fetch the WHOLE issue (api.getIssue) here purely
      // to read `.sla` -- but `currentIssue.sla` is already the response of
      // the loadIssue() call that just populated currentIssue a moment ago
      // (same GET /issues/:key endpoint, same computed `sla` field), so that
      // second full-ticket fetch was a pure duplicate of the initial page
      // load: same DB queries re-run, same potentially-multi-MB description/
      // comments payload re-sent over the wire, on every single ticket open,
      // for a field already sitting in state. There's no meaningful race
      // window between loadIssue() resolving and this effect firing (it fires
      // synchronously off of currentIssue's own fields), so currentIssue.sla
      // is equivalent to what the refetch would have returned.
      (async () => {
        try {
          const [vals, allFields] = await Promise.all([
            api.getCustomFieldValues(currentIssue.id).catch(() => [] as any[]),
            api.getCustomFields().catch(() => [] as any[])
          ]);
          const map: Record<string, string> = {};
          (vals || []).forEach((v: any) => { map[v.fieldId] = v.value; });

          const sla: any[] = currentIssue.sla || [];
          const now = new Date();
          // Build set of field ids that have a stored value on this issue (incl. automation-copied)
          const valFieldIds = new Set((vals || []).map((v: any) => v.fieldId).filter(Boolean));
          const slaFields = allFields.filter((f: any) => {
            if (f.isDeleted || f.source === 'system') return false;
            const ids: string[] = Array.isArray(f.spaceIds) ? f.spaceIds : [];
            const inSpace = ids.includes(currentIssue.spaceId) || valFieldIds.has(f.id) || valFieldIds.has(`cf_${f.id}`);
            if (!inSpace) return false;
            return (f.name || '').toLowerCase().includes('time to first response') ||
                   (f.name || '').toLowerCase().includes('time to resolution');
          });
          for (const cf of slaFields) {
            const cfName = (cf.name || '').toLowerCase();
            const matchedSLA = sla.find((s: any) => {
              const sName = (s.policyName || '').toLowerCase();
              return cfName.includes('time to first response') ? sName.includes('time to first response') : sName.includes('time to resolution');
            });
            if (matchedSLA) {
              const due = new Date(matchedSLA.dueTime);
              const isBreached = matchedSLA.isBreached || due < now;
              const desired = isBreached ? 'Yes' : 'No';
              if ((map[cf.id] || '') !== desired) {
                await api.setCustomFieldValue(currentIssue.id, cf.id, desired).catch(() => {});
                map[cf.id] = desired;
              }
            }
          }
          setCustomFieldValues(map);
        } catch { /* ignore */ }
      })();
    }
  }, [currentIssue?.spaceKey, currentIssue?.id, currentIssue?.spaceId, spaces, user?.id]);

  // Periodically re-check SLA breach status every 30s and sync custom fields
  useEffect(() => {
    if (!currentIssue?.id || !currentIssue?.spaceId) return;
    const syncSLA = async () => {
      try {
        const [freshIssue, allFields] = await Promise.all([
          api.getIssue(currentIssue.key),
          api.getCustomFields()
        ]);
        const sla = freshIssue.sla || [];
        const now = new Date();
        const slaFields = allFields.filter((f: any) => {
          if (f.isDeleted || f.source === 'system') return false;
          const ids: string[] = Array.isArray(f.spaceIds) ? f.spaceIds : [];
          const inSpace = ids.includes(currentIssue.spaceId);
          const isSLA = (f.name || '').toLowerCase().includes('time to first response') ||
                        (f.name || '').toLowerCase().includes('time to resolution');
          return inSpace && isSLA;
        });
        for (const cf of slaFields) {
          const cfName = (cf.name || '').toLowerCase();
          const matchedSLA = sla.filter((s: any) => !s.isCompleted).find((s: any) => {
            const sName = (s.policyName || '').toLowerCase();
            return cfName.includes('time to first response') ? sName.includes('time to first response') : sName.includes('time to resolution');
          });
          if (matchedSLA) {
            const due = new Date(matchedSLA.dueTime);
            const isBreached = matchedSLA.isBreached || due < now;
            const desired = isBreached ? 'Yes' : 'No';
            setCustomFieldValues(prev => {
              if ((prev[cf.id] || '') === desired) return prev;
              api.setCustomFieldValue(currentIssue.id, cf.id, desired).catch(() => {});
              return { ...prev, [cf.id]: desired };
            });
          }
        }
      } catch { /* ignore */ }
    };
    // Only while the tab is visible (lib/visible-interval).
    return setVisibleInterval(syncSLA, 30000);
  }, [currentIssue?.id, currentIssue?.spaceId, currentIssue?.key]);

  // ── Notification sound + polling for new comments on CUSTM (Customer_Board) ──
  const playNotificationSound = () => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      // Two-tone chime: higher note then lower note
      const notes = [880, 660];
      notes.forEach((freq, i) => {
        const osc  = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.18);
        gain.gain.setValueAtTime(0, ctx.currentTime + i * 0.18);
        gain.gain.linearRampToValueAtTime(0.4, ctx.currentTime + i * 0.18 + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.18 + 0.35);
        osc.start(ctx.currentTime + i * 0.18);
        osc.stop(ctx.currentTime + i * 0.18 + 0.36);
      });
    } catch { /* AudioContext not available */ }
  };

  useEffect(() => { editingCustomFieldRef.current = editingCustomField; }, [editingCustomField]);
  useEffect(() => { commentTextRef.current = commentText; }, [commentText]);

  useEffect(() => {
    if (!currentIssue?.id) return;

    // Seed known comment IDs from current comments on mount (no sound for existing)
    const seed = (currentIssue.comments || []).map((c: any) => c.id);
    knownCommentIds.current = new Set(seed);

    // Only while the tab is visible (lib/visible-interval) -- except on
    // Customer_Board, whose new-comment chime is meant for exactly the case
    // where the agent is in another tab, so it keeps polling there.
    const pollFn = async () => {
      // Don't silently overwrite the ticket out from under someone mid-edit
      // -- a field being edited or a comment draft in progress means don't
      // touch local state until they're done, even if the poll fires.
      if (editingCustomFieldRef.current || commentTextRef.current.trim() || pendingUpdateRef.current) return;
      try {
        const fresh = await api.getIssue(issueKey);
        const isCustm = currentIssue.spaceKey === 'CUSTM';
        const freshComments = (fresh?.comments || []).filter(
          (c: any) => c.authorName !== 'System' && c.author?.email !== 'system'
        );
        let hasNewComment = false;
        for (const c of freshComments) {
          if (!knownCommentIds.current.has(c.id)) {
            knownCommentIds.current.add(c.id);
            // Only sound for comments by someone other than the current user
            const commenterEmail = (c.author?.email || '').toLowerCase();
            const myEmail = (user?.email || '').toLowerCase();
            if (isCustm && commenterEmail !== myEmail) hasNewComment = true;
          }
        }
        // Any change at all (status, assignee, priority, a comment, anything
        // that bumps updatedAt) should show up without a manual refresh --
        // not just new comments, and not just on Customer_Board. The
        // notification chime stays Customer_Board-only (a support-inbox
        // cue, not something every board needs), but picking up the fresh
        // data itself applies everywhere.
        const changed = fresh?.updatedAt && fresh.updatedAt !== useStore.getState().currentIssue?.updatedAt;
        if (hasNewComment) playNotificationSound();
        if (hasNewComment || changed) loadIssue(issueKey);
      } catch { /* ignore polling errors */ }
    };
    if (currentIssue.spaceKey === 'CUSTM') {
      const poll = setInterval(pollFn, 15000);
      return () => clearInterval(poll);
    }
    return setVisibleInterval(pollFn, 15000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIssue?.spaceKey, currentIssue?.id, issueKey]);

  // Jira-style "Reply" -- this app has no real threaded comments, just the
  // same convention Jira itself uses: open a small composer directly under
  // the comment being replied to (not the main composer at the top, which
  // put the reply nowhere near the comment it referenced in any list of
  // real length), seeded with an @mention of whoever you're replying to. A
  // comment authored without a linked user account (rare, but possible for
  // an imported/legacy comment) has no id to mention -- fall back to plain,
  // unlinked "@Name" text so Reply still does something sensible instead of
  // silently no-op'ing.
  const handleReplyToComment = (comment: any) => {
    const authorId = comment.author?.id || comment.authorId;
    const mentionHtml = authorId
      ? buildMentionHtml({ id: authorId, firstName: comment.author?.firstName, lastName: comment.author?.lastName, email: comment.author?.email ?? comment.authorEmail })
      : `${(comment.author?.firstName ? `${comment.author.firstName} ${comment.author.lastName ?? ''}`.trim() : comment.authorName) ? `@${comment.author?.firstName ? `${comment.author.firstName} ${comment.author.lastName ?? ''}`.trim() : comment.authorName} ` : ''}`;
    setReplyingToCommentId(comment.id);
    setReplyText(mentionHtml);
  };

  // Submits the inline reply box the same way handleAddComment submits the
  // main composer (optimistic append, background refresh) -- kept separate
  // since both can't share one text/submitting state without one clobbering
  // the other if a reply and the main composer are both mid-flight.
  const handleSubmitReply = async () => {
    // isUploadingReply is also what disables the Save button, but relying on
    // that alone let a reply get saved mid-upload at least twice in
    // practice (CF-34455): the composed HTML still had its literal
    // "Uploading pasted image…" placeholder span frozen into it, never
    // replaced by the real image, because submission went through before
    // the embedded-image upload actually finished. Guard here too, matching
    // handleSaveEditComment's own existing isUploadingEditComment check.
    if (!replyText.trim() || submittingReply || isUploadingReply) return;
    if (HAS_PENDING_UPLOAD_PLACEHOLDER.test(replyText)) { setReplyError('An image is still uploading — wait for it to finish before sending.'); return; }
    setReplyError('');
    setSubmittingReply(true);
    const textToSubmit = replyText;
    const replyParentId = replyingToCommentId;
    const tempId = `opt-${Date.now()}`;
    setReplyText('');
    setReplyingToCommentId(null);
    const optimisticComment = {
      id: tempId,
      body: textToSubmit,
      isInternal: false,
      authorName: `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || user?.email || 'You',
      author: user,
      createdAt: new Date().toISOString(),
    };
    useStore.setState((s) => ({
      currentIssue: s.currentIssue
        ? { ...s.currentIssue, comments: [...(s.currentIssue.comments || []), optimisticComment] }
        : s.currentIssue,
    }));
    try {
      const saved = await api.addComment(issueKey, { body: textToSubmit, isInternal: false });
      if (saved?.id) knownCommentIds.current.add(saved.id);
      useStore.setState((s) => ({
        currentIssue: s.currentIssue
          ? { ...s.currentIssue, comments: (s.currentIssue.comments || []).map((c: any) => c.id === tempId ? (saved || c) : c) }
          : s.currentIssue,
      }));
      loadIssue(issueKey);
    } catch (err: any) {
      if (!err?.message?.includes('Duplicate comment')) {
        console.error(err);
        useStore.setState((s) => ({
          currentIssue: s.currentIssue
            ? { ...s.currentIssue, comments: (s.currentIssue.comments || []).filter((c: any) => c.id !== tempId) }
            : s.currentIssue,
        }));
        // Give the typed reply back and reopen the box so nothing is lost.
        setReplyText(textToSubmit);
        setReplyingToCommentId(replyParentId);
        setReplyError('Reply not saved — check your connection and click Save again.');
      }
    }
    finally { setSubmittingReply(false); }
  };

  const handleAddComment = async () => {
    // Same defensive guard as handleSubmitReply/handleSaveEditComment --
    // see handleSubmitReply's own comment for why relying solely on the
    // Save button's disabled={isUploadingComment} wasn't enough in practice.
    if (!commentText.trim() || submittingComment || isUploadingComment) return;
    if (HAS_PENDING_UPLOAD_PLACEHOLDER.test(commentText)) { setCommentError('An image is still uploading — wait for it to finish before saving.'); return; }
    setCommentError('');
    setSubmittingComment(true);
    const textToSubmit = commentText;
    const tempId = `opt-${Date.now()}`;
    setCommentText(''); // clear immediately to prevent double-submit
    // Append the comment right away — the previous version built this same
    // "optimistic" object but only appended it after awaiting the server response,
    // so it never actually showed until the round-trip finished.
    const optimisticComment = {
      id: tempId,
      body: textToSubmit,
      isInternal,
      authorName: `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || user?.email || 'You',
      author: user,
      createdAt: new Date().toISOString(),
    };
    useStore.setState((s) => ({
      currentIssue: s.currentIssue
        ? { ...s.currentIssue, comments: [...(s.currentIssue.comments || []), optimisticComment] }
        : s.currentIssue,
    }));
    try {
      const saved = await api.addComment(issueKey, { body: textToSubmit, isInternal });
      setIsInternal(false);
      // Mark this comment as known so the poll doesn't fire a sound for our own comment
      if (saved?.id) knownCommentIds.current.add(saved.id);
      // Swap the placeholder for the real saved comment (real id/timestamps)
      useStore.setState((s) => ({
        currentIssue: s.currentIssue
          ? { ...s.currentIssue, comments: (s.currentIssue.comments || []).map((c: any) => c.id === tempId ? (saved || c) : c) }
          : s.currentIssue,
      }));
      // Background refresh to sync server state (don't await — no spinner)
      loadIssue(issueKey);
    } catch (err: any) {
      // 409 duplicate means the comment was already saved — don't restore text
      if (!err?.message?.includes('Duplicate comment')) {
        console.error(err);
        setCommentText(textToSubmit); // restore text on non-duplicate failures
        setCommentError('Comment not saved — check your connection and click Save again.');
        useStore.setState((s) => ({
          currentIssue: s.currentIssue
            ? { ...s.currentIssue, comments: (s.currentIssue.comments || []).filter((c: any) => c.id !== tempId) }
            : s.currentIssue,
        }));
      }
    }
    finally { setSubmittingComment(false); }
  };

  // Unlike handleAddComment, this used to be an inline async onClick with no
  // try/catch and no in-flight state at all -- a transient failure (network
  // blip, a slow request) threw an unhandled rejection, left the edit box
  // open with no feedback, and nothing stopped the button from being clicked
  // again mid-request. Reported as "comment save doesn't work on the first
  // click" -- it silently failed the first time with zero visible sign
  // anything had gone wrong, so the natural next move was to click again.
  const handleSaveEditComment = async (commentId: string) => {
    if (!editingCommentText.trim() || isUploadingEditComment || submittingEditComment) return;
    if (HAS_PENDING_UPLOAD_PLACEHOLDER.test(editingCommentText)) { setEditCommentError('An image is still uploading — wait for it to finish before saving.'); return; }
    setEditCommentError('');
    setSubmittingEditComment(true);
    try {
      await api.updateComment(commentId, { body: editingCommentText });
      setEditingCommentId(null);
      loadIssue(issueKey);
    } catch (err: any) {
      console.error(err);
      setEditCommentError(err?.message || 'Failed to save comment. Please try again.');
    } finally {
      setSubmittingEditComment(false);
    }
  };

  // Optimistic toggle, then reconcile with the server's actual reactions map
  // (source of truth for concurrent reactors) rather than trusting the local
  // guess -- two people reacting to the same comment within the same second
  // would otherwise have each browser's optimistic state stomp the other's.
  const handleToggleReaction = async (commentId: string, emoji: string) => {
    const myId = user?.id;
    useStore.setState((s) => {
      if (!s.currentIssue) return s;
      const comments = (s.currentIssue.comments || []).map((c: any) => {
        if (c.id !== commentId) return c;
        const reactions = { ...(c.reactions || {}) };
        const existing: string[] = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
        const already = myId && existing.includes(myId);
        const next = already ? existing.filter((id) => id !== myId) : [...existing, myId].filter(Boolean);
        if (next.length) reactions[emoji] = next; else delete reactions[emoji];
        return { ...c, reactions };
      });
      return { currentIssue: { ...s.currentIssue, comments } };
    });
    try {
      const result = await api.toggleCommentReaction(commentId, emoji);
      useStore.setState((s) => {
        if (!s.currentIssue) return s;
        const comments = (s.currentIssue.comments || []).map((c: any) =>
          c.id === commentId ? { ...c, reactions: result?.reactions ?? c.reactions } : c
        );
        return { currentIssue: { ...s.currentIssue, comments } };
      });
    } catch { /* optimistic state stands; next full reload will correct it if this truly failed */ }
  };

  // displayPatch covers relational fields (assignee, status) whose visible name/avatar
  // lives on a different key than the raw id being saved (issue.assignee vs assigneeId).
  const handleUpdate = async (field: string, value: any, displayPatch?: Record<string, any>, onError?: (err: any) => void) => {
    const prevValue = (issue as any)?.[field];
    const patchKeys = displayPatch ? Object.keys(displayPatch) : [];
    const prevDisplay: Record<string, any> = {};
    for (const k of patchKeys) prevDisplay[k] = (issue as any)?.[k];
    // Reflect the change immediately instead of waiting on a PATCH + full reissue
    // fetch before anything on screen moves — sync with the server in the
    // background and revert only if the request actually fails.
    useStore.setState(s => ({
      currentIssue: s.currentIssue ? { ...s.currentIssue, [field]: value, ...(displayPatch || {}) } as any : s.currentIssue,
    }));
    setEditing(null);
    pendingUpdateRef.current = true;
    try {
      await api.updateIssue(issueKey, { [field]: value });
      loadIssue(issueKey);
    } catch (err) {
      console.error(err);
      useStore.setState(s => ({
        currentIssue: s.currentIssue ? { ...s.currentIssue, [field]: prevValue, ...prevDisplay } as any : s.currentIssue,
      }));
      // Default: say so visibly instead of silently reverting.
      if (onError) onError(err);
      else showPageMsg(`Change not saved: ${(err as any)?.message || 'please try again.'}`);
    } finally {
      pendingUpdateRef.current = false;
    }
  };

  const [slaWaiverBusyId, setSlaWaiverBusyId] = useState<string | null>(null);
  // Step 1: open the inline reason/confirm row in the SLA panel.
  const handleSlaWaiver = (policyId: string, waive: boolean) => {
    setSlaWaiverPending({ policyId, waive });
    setSlaWaiverReason('');
    setSlaWaiverError('');
  };
  // Step 2: the inline Confirm button.
  const confirmSlaWaiver = async () => {
    if (!slaWaiverPending || slaWaiverBusyId) return;
    const { policyId, waive } = slaWaiverPending;
    const reason = waive ? (slaWaiverReason.trim() || undefined) : undefined;
    setSlaWaiverBusyId(policyId);
    setSlaWaiverError('');
    try {
      await api.setSlaWaiver(issueKey, policyId, waive, reason);
      setSlaWaiverPending(null);
      await loadIssue(issueKey);
    } catch (err: any) {
      setSlaWaiverError(err?.message || 'Failed to update the SLA waiver.');
    } finally {
      setSlaWaiverBusyId(null);
    }
  };

  // The board-specific custom fields below (Combination, Product Type, Project
  // Manager, etc.) used to await BOTH the PATCH and a full loadIssue() re-fetch
  // before closing the edit UI — but PATCH /issues/:key already returns the
  // fully updated issue, so that second full re-fetch (comments, attachments,
  // activity, SLA, everything) was a wasted extra round-trip making every save
  // feel slow just to get back data the PATCH response already had. Same
  // optimistic-update pattern as handleUpdate above: reflect the change and
  // close the editor immediately, sync with the server in the background.
  const saveCustomField = (key: string, newVal: any) => {
    const prevValue = (issue as any)?.[key];
    useStore.setState(s => ({
      currentIssue: s.currentIssue ? { ...s.currentIssue, [key]: newVal } as any : s.currentIssue,
    }));
    setEditingCustomField(null);
    api.updateIssue(issueKey, { [key]: newVal }).then((res: any) => {
      // Editing a resolved ticket reopens it server-side -- refresh so the
      // status and History show Reopen.
      if (res?.autoReopened) loadIssue(issueKey);
    }).catch((e: any) => {
      console.error(`Save ${key} failed`, e);
      useStore.setState(s => ({
        currentIssue: s.currentIssue ? { ...s.currentIssue, [key]: prevValue } as any : s.currentIssue,
      }));
      showPageMsg(`Not saved: ${e?.message || 'please try again.'}`);
    });
  };

  // Custom-field ✓ save: on failure keep the editor open with an inline "Not saved".
  const saveCustomFieldValue = async (cfId: string, nativeKey: string | undefined, value: string) => {
    if (savingCustomField || !currentIssue) return;
    setSavingCustomField(true);
    setCustomFieldSaveError('');
    try {
      await Promise.all([
        api.setCustomFieldValue(currentIssue.id, cfId, value),
        ...(nativeKey ? [api.updateIssue(issueKey, { [nativeKey]: value })] : []),
      ]);
      setCustomFieldValues(prev => ({ ...prev, [cfId]: value }));
      setEditingCustomField(null);
      loadIssue(issueKey);
    } catch (e: any) {
      console.error('Save custom field failed', e);
      setCustomFieldSaveError(`Not saved: ${e?.message || 'please try again.'}`);
    } finally {
      setSavingCustomField(false);
    }
  };

  // Clears just the AI-drafted suggestion (never touches the real
  // rootCause/fixDescription field) so a suggestion the agent doesn't want
  // stops showing, without needing the LLM to draft a new one.
  const dismissAiSuggestion = (field: 'rootCause' | 'fixDescription') => {
    const aiKey = field === 'rootCause' ? 'aiSuggestedRootCause' : 'aiSuggestedFixDescription';
    useStore.setState(s => ({
      currentIssue: s.currentIssue ? { ...s.currentIssue, [aiKey]: null } as any : s.currentIssue,
    }));
    api.dismissAiSuggestion(issueKey, field).catch((e: any) => {
      console.error('Dismiss AI suggestion failed', e);
    });
  };

  // Shared renderer for the board-specific custom fields below — this exact
  // view/edit/save structure was duplicated ~8 times (once per board), differing
  // only in which fields/options each board uses. Also adds a search box to
  // multiselect fields with more than a handful of options (Combination has
  // 70+, Client Name has 90+), instead of just a plain scrollable checkbox list.
  const renderCustomField = (
    key: string,
    label: string,
    type: 'select' | 'multiselect' | 'tags' | 'text' | 'textarea',
    options: string[] | undefined,
    editPrefix: string,
    allowOther?: boolean,
  ) => {
    const rawVal = (issue as any)[key];
    const currentVal = Array.isArray(rawVal) ? rawVal : (rawVal || '');
    const displayVal = Array.isArray(currentVal) ? currentVal.join(', ') : currentVal;
    const editKey = `${editPrefix}_${key}`;
    const allOptions = options || [];
    const filteredOptions = customFieldSearch.trim()
      ? allOptions.filter(o => o.toLowerCase().includes(customFieldSearch.trim().toLowerCase()))
      : allOptions;
    // Same condition getMissingCoreFields() already enforces before letting
    // the ticket resolve -- Root Cause/Fix Description are mandatory while
    // the ticket is in Dev's or Migration's own queue (see that function's
    // own comment for why both). Shows the red asterisk up front instead of
    // only surfacing "this is required" as a blocking popup at the moment
    // someone tries to resolve it.
    const _reqDeptLower = ((issue as any)?.current_department || '').trim().toLowerCase();
    const isRequiredNow = (key === 'rootCause' || key === 'fixDescription')
      && (_reqDeptLower === 'dev' || _reqDeptLower === 'migration')
      && !isMandatoryFieldsExemptDept();
    return (
      <PropRow key={key} label={label} required={isRequiredNow}>
        {editingCustomField === editKey ? (
          <div className="flex flex-col gap-1 px-1.5 py-1" onClick={e => e.stopPropagation()}>
            {type === 'textarea' ? (
              <textarea value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus rows={3}
                className="border border-blue-400 rounded px-2 py-1 text-[12px] focus:outline-none w-full resize-none" />
            ) : type === 'text' ? (
              <input value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                className="border border-blue-400 rounded px-2 py-0.5 text-[12px] focus:outline-none w-full" />
            ) : type === 'select' ? (
              <div className="flex flex-col gap-1">
                <select
                  value={allowOther && customFieldOtherMode ? '__other__' : customFieldEditValue}
                  onChange={e => {
                    if (e.target.value === '__other__') {
                      setCustomFieldOtherMode(true);
                      setCustomFieldEditValue('');
                    } else {
                      setCustomFieldOtherMode(false);
                      setCustomFieldEditValue(e.target.value);
                    }
                  }}
                  autoFocus
                  className="border border-blue-400 rounded px-2 py-0.5 text-[12px] focus:outline-none bg-white">
                  <option value="">None</option>
                  {allOptions.map(o => <option key={o} value={o}>{o}</option>)}
                  {allowOther && <option value="__other__">Other</option>}
                </select>
                {allowOther && customFieldOtherMode && (
                  <input value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                    placeholder="Type a value"
                    className="border border-blue-400 rounded px-2 py-0.5 text-[12px] focus:outline-none w-full" />
                )}
              </div>
            ) : type === 'tags' ? (
              <input value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                placeholder="Comma-separated values"
                className="border border-blue-400 rounded px-2 py-0.5 text-[12px] focus:outline-none w-full" />
            ) : (
              /* multiselect — rich dropdown: selected chips (each removable on
                 its own), search, checkboxes -- and every toggle saves
                 immediately instead of waiting on a separate Save click, so
                 picking or removing a value takes effect right away, the same
                 as every other rich multiselect in this app (Filters,
                 CreateIssueModal). Still dedupes on every commit for the same
                 reason as the Save button below. */
              (() => {
                const selected = customFieldEditValue.split(',').map(s => s.trim()).filter(Boolean);
                const commit = (updated: string[]) => {
                  const deduped = Array.from(new Set(updated.map(s => s.trim()).filter(Boolean)));
                  setCustomFieldEditValue(deduped.join(', '));
                  saveCustomField(key, deduped);
                  setEditingCustomField(editKey);
                };
                return (
                  <div className="border border-blue-400 rounded bg-white overflow-hidden">
                    {selected.length > 0 && (
                      <div className="flex flex-wrap gap-1 p-1.5 border-b border-gray-100">
                        {selected.map(o => (
                          <span key={o} className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 text-[11px] font-medium px-2 py-0.5 rounded-full border border-blue-200">
                            {o}
                            <button type="button" onClick={() => commit(selected.filter(s => s !== o))} className="hover:text-red-500">
                              <X size={10} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    {allOptions.length > 8 && (
                      <input value={customFieldSearch} onChange={e => setCustomFieldSearch(e.target.value)} autoFocus
                        placeholder={`Search ${allOptions.length} options…`}
                        className="w-full px-2 py-1 text-[12px] border-b border-gray-200 focus:outline-none" />
                    )}
                    <div className="flex flex-col gap-0.5 max-h-40 overflow-y-auto p-1.5">
                      {filteredOptions.length === 0 && (
                        <p className="text-[11px] text-gray-400 px-1 py-1">No matches</p>
                      )}
                      {filteredOptions.map(o => {
                        const checked = selected.includes(o);
                        return (
                          <label key={o} className="flex items-center gap-1.5 text-[12px] cursor-pointer hover:bg-gray-50 px-1 rounded">
                            <input type="checkbox" checked={checked} onChange={() => {
                              commit(checked ? selected.filter(s => s !== o) : [...selected, o]);
                            }} />
                            {o}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })()
            )}
            <div className="flex gap-1 mt-0.5">
              <button onClick={() => {
                // Dedupe on save -- a value already carrying a duplicate
                // (several boards have overlapping option lists for the same
                // field, e.g. Combination, so the same text can get re-added
                // through a different render path) could never be cleaned
                // up otherwise: unchecking only toggles whether a value is
                // present at all, so a duplicated entry was all-or-nothing
                // to remove, never reducible to just one copy.
                const newVal = (type === 'multiselect' || type === 'tags')
                  ? Array.from(new Set(customFieldEditValue.split(',').map(s => s.trim()).filter(Boolean)))
                  : customFieldEditValue;
                saveCustomField(key, newVal);
              }} className="text-[11px] bg-blue-600 text-white px-2 py-0.5 rounded hover:bg-blue-700">Save</button>
              <button onClick={() => setEditingCustomField(null)} className="text-[11px] text-gray-500 px-2 py-0.5 rounded hover:bg-gray-100">Cancel</button>
            </div>
          </div>
        ) : (
          <button onClick={() => {
            setEditingCustomField(editKey);
            setCustomFieldEditValue(Array.isArray(currentVal) ? currentVal.join(', ') : currentVal);
            setCustomFieldOtherMode(!!allowOther && type === 'select' && !!currentVal && !allOptions.includes(currentVal as string));
          }}
            className="text-[13px] hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full text-left">
            {displayVal
              ? <span className="text-gray-700 whitespace-pre-wrap break-words">{displayVal}</span>
              : <span className="text-gray-400">None</span>}
          </button>
        )}
        {/* AI-drafted suggestion -- only for Root Cause / Fix Description,
            only when the real field is still empty, never auto-applied.
            Accept reuses the exact same saveCustomField path a manual edit
            already goes through, so it still logs to history and notifies
            admins like any other edit -- this is purely a drafted starting
            point, not a silent auto-fill. */}
        {!displayVal && editingCustomField !== editKey && (key === 'rootCause' || key === 'fixDescription') && (() => {
          const suggestion = key === 'rootCause'
            ? (issue as any).aiSuggestedRootCause
            : (issue as any).aiSuggestedFixDescription;
          if (!suggestion) return null;
          return (
            <div className="mt-1.5 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-2">
              <p className="text-[10px] font-semibold text-violet-700 uppercase tracking-wide mb-1">✨ AI suggests</p>
              <p className="text-[12px] text-gray-700 whitespace-pre-wrap break-words mb-1.5">{suggestion}</p>
              <div className="flex gap-2">
                <button
                  onClick={() => saveCustomField(key, suggestion)}
                  className="text-[11px] bg-violet-600 text-white px-2 py-0.5 rounded hover:bg-violet-700">
                  Accept
                </button>
                <button
                  onClick={() => dismissAiSuggestion(key)}
                  className="text-[11px] text-gray-500 px-2 py-0.5 rounded hover:bg-gray-100">
                  Dismiss
                </button>
              </div>
            </div>
          );
        })()}
      </PropRow>
    );
  };

  // IT Administration (space key "IA") never collects Combination/Product
  // Type/Project Manager/Root Cause/Fix Description in the first place —
  // Create Issue only shows those migration-only fields for migration-style
  // boards (see NON_MIGRATION_SPACE_KEYS in CreateIssueModal.tsx). Enforcing
  // them here at resolve/department-change time made every IT Administration
  // ticket permanently unresolvable over fields it was never asked to fill
  // in. IT Administration is its own standalone space, NOT a department
  // inside another board, so this has to key off the ticket's spaceKey, not
  // current_department (an earlier version of this check matched
  // current_department === 'IT Administration', which never matched here at
  // all and left this board's tickets just as unresolvable as before).
  // Defined as a function (not evaluated inline) since `issue` itself isn't
  // declared until later in this component — same reason getMissingCoreFields
  // below is a function rather than a plain value.
  // QA gets the same full exemption as the IA space -- by request, resolving
  // a QA-queue ticket was blocking on Project Pool/Project Manager/etc. the
  // same way IA's own tickets used to before that exemption existed above.
  // SAT_Board (SB) belongs in the same exemption as IA -- CreateIssueModal's
  // NON_MIGRATION_SPACE_KEYS already exempts both IA and SB from these same
  // fields at creation time (they're never shown/required there), but this
  // resolve-time check only ever matched IA, so an SB ticket could be
  // created with them correctly left blank and then get stuck unresolvable
  // the moment someone tried to close it -- confirmed for real on CF-33408.
  const isMandatoryFieldsExemptDept = () => {
    if (['IA', 'SB', 'ITS'].includes((issue?.spaceKey || '').toUpperCase())) return true;
    const dept = ((issue as any)?.current_department || '').trim().toLowerCase();
    return dept === 'qa';
  };

  // Combination / Product Type / Project Manager must be filled before resolving a ticket
  // OR moving it to another department — shared by handleStatusChange and department change.
  // Infra tickets skip these three the same way CreateIssueModal already
  // exempts them at creation time (skipsInfraOptionalFields there) -- this
  // resolve-time check was never updated to match, so an Infra ticket could
  // be created with those fields correctly left blank and then get
  // permanently stuck unresolvable the moment someone tried to close it.
  const getMissingCoreFields = (): string[] => {
    if (isMandatoryFieldsExemptDept()) return [];
    const isInfraDept = ((issue as any)?.current_department || '').trim().toLowerCase() === 'infra';
    const missing: string[] = [];
    const alwaysRequired: { name: string; key: string }[] = isInfraDept ? [] : [
      { name: 'Project Manager', key: 'projectManager' },
      { name: 'Product Type',    key: 'productType'    },
      { name: 'Combination',     key: 'combination'    },
    ];
    // Root Cause / Fix Description capture why a bug happened and what
    // actually fixed it. Required resolving a Dev ticket (its own
    // resolution workflow) -- and, per explicit request, also required
    // resolving a Migration ticket, since Migration's own tickets just as
    // often need their own documented root cause and fix (e.g. a migration
    // script fix, a client-side config issue) even when Dev was never
    // involved. Not required for any OTHER department (QA/Infra/etc.),
    // which don't have the same "bug and fix" shape.
    const deptLower = ((issue as any)?.current_department || '').toLowerCase();
    if (deptLower === 'dev' || deptLower === 'migration') {
      alwaysRequired.push({ name: 'Root Cause', key: 'rootCause' }, { name: 'Fix Description', key: 'fixDescription' });
    }
    for (const f of alwaysRequired) {
      const cfEntry = customFields.find(cf => cf.name?.toLowerCase() === f.name.toLowerCase());
      const val = (cfEntry ? customFieldValues[cfEntry.id] : null) || (issue as any)?.[f.key];
      if (!val || val.toString().trim() === '') missing.push(f.name);
    }
    // Worklog is no longer checked here -- handleStatusChange's own
    // worklogRequiredModal gate now covers it for every status change
    // (including resolving) across all four dept-queue departments
    // (Migration/Dev/Infra/QA), not just Dev/Migration at resolve time.
    return missing;
  };

  const handleStatusChange = async (statusId: string, skipWorklogGate = false) => {
    setShowStatusDropdown(false);
    // Check if moving to a "done" category status — validate required fields
    const targetStatus = spaceStatuses.find(s => s.id === statusId);
    // Defense in depth: the server is the authoritative source for the
    // mandatory-worklog gate below and can reject a change this function's
    // own pre-check let through (e.g. a stale local `issue` snapshot after
    // an earlier optimistic update's background loadIssue() hadn't landed
    // yet when this was clicked -- confirmed for real on CF-35078). Without
    // this, that rejection just showed a dead-end native alert() with no
    // way to act on it; recovering into the same worklog modal here means
    // logging work and retrying always works regardless of what caused the
    // client-side check to be wrong.
    const isWorklogGateError = (msg: unknown) => /^Log work against this ticket in .+ before changing its status\.$/.test(String(msg || ''));
    const handleStatusChangeError = (err: any) => {
      if (isWorklogGateError(err?.message)) { setWorklogRequiredModal({ pendingStatusId: statusId }); return; }
      showPageMsg(err?.message || 'Failed to change status.');
    };

    // Mandatory worklog before EVERY status change on a department-queue
    // ticket (Migration/Dev/Infra/QA) -- by explicit request: not just once
    // per department, but every single time the status is changed, however
    // many times that happens. Deliberately always fires (no "already
    // logged one for this department, skip it next time" check) -- a fresh
    // worklog entry is required for every transition. Exception: the
    // "starting work" transition itself (todo -> in_progress, e.g. Open ->
    // In Progress) is skipped -- by explicit follow-up request, nothing has
    // actually been worked on yet at that point, so there's nothing real to
    // log; every OTHER transition, including leaving in_progress again
    // right after, still asks. Scoped naturally to real dept-queue tickets
    // only: current_department is never set on IA/SB/other non-queue
    // boards, so they're unaffected. Takes priority over the 'done'-
    // category missing-fields check below -- worklog is always addressed
    // first; handleWorklogGateSubmit retries this same function afterward
    // (with skipWorklogGate, since it just logged one itself), so a resolve
    // still correctly prompts for Root Cause/Fix Description/etc. next if
    // any of those are also still missing.
    const currentDeptForWorklogGate = ((issue as any)?.current_department || '').trim();
    const DEPTS_REQUIRING_WORKLOG_EVERY_CHANGE = ['migration', 'dev', 'infra', 'qa'];
    // Category values aren't consistently spelled across this data set --
    // confirmed for real that 32 of 43 "in progress"-shaped status rows in
    // TESTIN store "in-progress" (hyphen) while the rest use "in_progress"
    // (underscore); same for a handful of dept_statuses entries. Normalize
    // both sides before comparing, or this exemption silently never matched
    // for any status using the hyphenated spelling.
    const normalizeCategory = (c: unknown) => String(c || '').replace(/-/g, '_');
    const isStartingWork = normalizeCategory(getEffectiveIssueStatus(issue as any).category) === 'todo'
      && normalizeCategory(targetStatus?.category) === 'in_progress';
    if (
      !skipWorklogGate &&
      !isStartingWork &&
      currentDeptForWorklogGate &&
      DEPTS_REQUIRING_WORKLOG_EVERY_CHANGE.includes(currentDeptForWorklogGate.toLowerCase()) &&
      statusId !== getEffectiveIssueStatus(issue as any).id &&
      worklogSatisfiedStatusIdRef.current !== statusId
    ) {
      setWorklogRequiredModal({ pendingStatusId: statusId });
      return;
    }

    if (targetStatus?.category === 'done') {
      const missing: string[] = getMissingCoreFields();

      if (!isMandatoryFieldsExemptDept()) {
        // Any other custom fields explicitly marked required
        const nativeKey: Record<string, string> = {
          'Customer Name': 'customerName', 'Client Name': 'clientName',
          'Work Type': 'workType', 'Product Type': 'productType',
          'Combination': 'combination', 'Project Manager': 'projectManager',
        };
        for (const cf of customFields.filter(c => c.required)) {
          if (missing.includes(cf.name) || ['Project Manager', 'Product Type', 'Combination'].includes(cf.name)) continue; // already checked
          const val = customFieldValues[cf.id] || (nativeKey[cf.name] ? (issue as any)?.[nativeKey[cf.name]] : null);
          if (!val || val.toString().trim() === '') missing.push(cf.name);
        }

        // Assignee must be set
        if (!issue?.assignee) missing.push('Assignee');
      }

      if (missing.length > 0) {
        setMandatoryModal({ missingFields: missing, pendingStatusId: statusId, context: 'resolve' });
        return;
      }
    }
    // Root Cause / Fix Description previously also blocked Dev handing a
    // ticket off to Migration specifically, not just resolving it --
    // reverted by explicit request: these two fields should only ever
    // block at the point of actually resolving a ticket (the
    // targetStatus?.category === 'done' check above), never at any other
    // status/department transition. The red-asterisk indicator on the
    // fields themselves (see renderCustomField's isRequiredNow) still
    // shows early as a heads-up while the ticket sits in Dev/Migration --
    // only the hard block at this handoff point is removed.
    // Custom queue status (qst_...) — can't set as issue.statusId (not a DB record).
    // Store in dept_statuses[current_department] instead.
    if (statusId.startsWith('qst_') && targetStatus) {
      const dept = (issue as any).current_department;
      if (dept) {
        const prevDeptStatuses = (issue as any).dept_statuses;
        const prevDepartment = (issue as any).current_department;
        const queueSt = {
          id: statusId, name: (targetStatus as any).name,
          color: (targetStatus as any).color || '#64748B', category: (targetStatus as any).category || 'todo',
        };
        // Picking a queue-scoped "Routed to X" status (the common case --
        // most departments' own custom queues offer these, e.g. Dev's
        // "Routed to Migration") triggers the SAME backend department
        // handoff as the plain-status "Routed to X" path above (dept_sla
        // pause/resume, current_department change, round-robin assignee),
        // but this branch's optimistic patch only ever touched
        // dept_statuses -- Department visibly lagged a full network
        // round-trip behind the status badge until loadIssue() landed.
        // Same routedMatch fix as the plain-status branch: parse the
        // target department out of the status name and update both
        // fields in the one optimistic patch.
        const queueRoutedMatch = queueSt.name?.match(/^(?:waiting\s+for|routed\s+to)\s+(.+)$/i);
        useStore.setState(s => ({
          currentIssue: s.currentIssue ? {
            ...s.currentIssue,
            dept_statuses: { ...(s.currentIssue as any).dept_statuses, [dept]: queueSt },
            ...(queueRoutedMatch ? { current_department: queueRoutedMatch[1].trim() } : {}),
          } as any : s.currentIssue,
        }));
        setShowStatusDropdown(false);
        pendingUpdateRef.current = true;
        worklogSatisfiedStatusIdRef.current = null;
        try {
          await api.updateIssue(issueKey, {
            queueStatusId: statusId,
            queueStatusName: queueSt.name,
            queueStatusColor: queueSt.color,
            queueStatusCategory: queueSt.category,
            // The department this status was picked FOR -- the dropdown that
            // produced statusId/queueSt above was rendered for THIS department's
            // own queue. Lets the backend detect the ticket having moved to a
            // different department between dropdown-render and this request
            // landing (see the queueStatusDept check in jira-pg-api.ts) instead
            // of silently writing this department's picked status under
            // whatever department the ticket happens to be in by then.
            queueStatusDept: dept,
          } as any);
          loadIssue(issueKey);
        } catch (err: any) {
          console.error(err);
          useStore.setState(s => ({
            currentIssue: s.currentIssue ? { ...s.currentIssue, dept_statuses: prevDeptStatuses, current_department: prevDepartment } as any : s.currentIssue,
          }));
          handleStatusChangeError(err);
        } finally {
          pendingUpdateRef.current = false;
        }
        return;
      }
    }
    // A "Routed to X" status is a department handoff -- the backend updates
    // current_department in the SAME request as the status change, but the
    // optimistic patch below only ever touched `status`, so the status badge
    // updated instantly while the Department field visibly lagged behind it
    // until the follow-up loadIssue() refetch landed a moment later (the
    // "changing twice" report: one field updates, then the other catches up
    // separately instead of together). Parse the target department straight
    // from the status name so both update in the same optimistic patch.
    const routedMatch = targetStatus?.name?.match(/^(?:waiting\s+for|routed\s+to)\s+(.+)$/i);
    worklogSatisfiedStatusIdRef.current = null;
    await handleUpdate('statusId', statusId, targetStatus
      ? {
          status: { id: targetStatus.id, name: targetStatus.name, category: (targetStatus as any).category, color: (targetStatus as any).color },
          ...(routedMatch ? { current_department: routedMatch[1].trim() } : {}),
        }
      : undefined,
      handleStatusChangeError
    );
  };

  const handleAssigneeChange = async (assigneeId: string | null) => {
    setShowAssigneeDropdown(false);
    const member = assigneeId ? spaceMembers.find(m => m.id === assigneeId) : null;
    await handleUpdate('assigneeId', assigneeId, {
      assignee: member ? { id: member.id, firstName: member.firstName, lastName: member.lastName, email: (member as any).email, avatarUrl: (member as any).avatarUrl ?? null } : null,
    });
  };

  // Tickets migrated from Jira, or created without a reporter being picked,
  // can end up with no reporter at all — previously there was no way to set
  // one afterward since this field had no edit UI, unlike every other
  // property. Mirrors handleAssigneeChange.
  const handleReporterChange = async (reporterId: string | null) => {
    setShowReporterDropdown(false);
    const member = reporterId ? spaceMembers.find(m => m.id === reporterId) : null;
    await handleUpdate('reporterId', reporterId, {
      reporter: member ? { id: member.id, firstName: member.firstName, lastName: member.lastName, email: (member as any).email, avatarUrl: (member as any).avatarUrl ?? null } : null,
    });
  };

  const handlePriorityChange = async (priority: string) => {
    await handleUpdate('priority', priority);
    // Reset SLA custom fields to 'No' when priority changes (new SLA cycle starts)
    const slaCustomFields = customFields.filter(cf => {
      const name = (cf.name || '').toLowerCase();
      return name.includes('time to first response') || name.includes('time to resolution');
    });
    for (const cf of slaCustomFields) {
      if ((customFieldValues[cf.id] || '').toLowerCase() === 'yes') {
        try {
          await api.setCustomFieldValue(issue.id, cf.id, 'No');
          setCustomFieldValues(prev => ({ ...prev, [cf.id]: 'No' }));
        } catch { /* ignore */ }
      }
    }
  };

  const handleTypeChange = async (type: string) => {
    setShowTypeDropdown(false);
    await handleUpdate('type', type);
  };

  const MAX_ATTACHMENT_BYTES = 2000 * 1024 * 1024; // 2GB (just under the web server limit), matches the server-side cap
  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    // Selecting multiple files (or a whole folder, via the folder-picker input)
    // used to only upload files[0] — everything else picked was silently
    // dropped with no error. Upload every selected file, immediately and in
    // parallel, so "attach" behaves the same whether it's one file or a
    // hundred picked from a folder.
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    setUploadingAttachCount(files.length);
    setAttachUploadError('');
    // Collected so a failure is shown next to Attach instead of only in the console.
    const failed: string[] = [];
    await Promise.all(files.map(async (file) => {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        console.error(`"${file.name}" is too large (max 2GB).`);
        failed.push(`${file.name} (too large, max 2GB)`);
        return;
      }
      // Directory-picked files only carry their bare name (file.name); the
      // browser fills in webkitRelativePath with the folder-qualified path
      // (e.g. "reports/summary.pdf") — pass that through so two files with
      // the same name in different subfolders don't look identical here.
      const displayName = (file as any).webkitRelativePath || file.name;
      try {
        await api.uploadAttachment(issueKey, file, displayName);
      } catch (err: any) {
        console.error(err);
        failed.push(`${displayName} (${err?.message || 'upload failed'})`);
      }
    }));
    setUploadingAttachCount(0);
    if (failed.length) setAttachUploadError(`${failed.length} file${failed.length > 1 ? 's' : ''} not uploaded: ${failed.join(', ')}`);
    loadIssue(issueKey);
  };

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resyncingJira, setResyncingJira] = useState(false);
  const handleResyncFromJira = async () => {
    if (resyncingJira) return;
    setResyncingJira(true);
    try {
      const result = await api.resyncFromJira(issueKey);
      await loadIssue(issueKey);
      showPageMsg(`Resynced from Jira — ${result.commentCount} comment(s), ${result.attachmentCount} attachment(s).`, 'info');
    } catch (e: any) {
      showPageMsg(e?.message || 'Resync failed. Please try again.');
    } finally {
      setResyncingJira(false);
    }
  };
  const [previewAttach, setPreviewAttach] = useState<{url: string; name: string; mime: string} | null>(null);
  // CSV has no browser-native inline renderer -- pointing an <iframe> or a
  // direct navigation at one just triggers a download, which is exactly the
  // "clicking opens the ticket then silently downloads" bug this fixes.
  // Fetch and parse it ourselves so it can render as an actual table.
  const [csvPreviewRows, setCsvPreviewRows] = useState<string[][] | null>(null);
  const [csvPreviewError, setCsvPreviewError] = useState<string | null>(null);
  useEffect(() => {
    if (!previewAttach || previewAttach.mime !== 'text/csv') { setCsvPreviewRows(null); setCsvPreviewError(null); return; }
    setCsvPreviewRows(null);
    setCsvPreviewError(null);
    let cancelled = false;
    fetch(previewAttach.url)
      .then(res => { if (!res.ok) throw new Error(`Failed to load file (${res.status})`); return res.text(); })
      .then(text => { if (!cancelled) setCsvPreviewRows(parseCsv(text)); })
      .catch(err => { if (!cancelled) setCsvPreviewError(err.message || 'Failed to load preview'); });
    return () => { cancelled = true; };
  }, [previewAttach]);

  // Same rationale as the CSV preview above -- an .xlsx/.xls has no browser-
  // native inline renderer either (it's a binary/zip format, not plain
  // text), so a direct link just downloads it instead of showing anything.
  // Parse the first sheet into the same row-of-cells shape parseCsv already
  // produces, so it can reuse the exact same table markup.
  const isXlsxPreview = previewAttach?.mime === XLSX_MIME || previewAttach?.mime === XLS_MIME;
  const [xlsxPreviewRows, setXlsxPreviewRows] = useState<string[][] | null>(null);
  const [xlsxPreviewError, setXlsxPreviewError] = useState<string | null>(null);
  useEffect(() => {
    if (!isXlsxPreview) { setXlsxPreviewRows(null); setXlsxPreviewError(null); return; }
    setXlsxPreviewRows(null);
    setXlsxPreviewError(null);
    let cancelled = false;
    fetch(previewAttach!.url)
      .then(res => { if (!res.ok) throw new Error(`Failed to load file (${res.status})`); return res.arrayBuffer(); })
      // The Excel library (~400 KB) is loaded only when an Excel attachment
      // is previewed -- it used to be imported at the top of this page, so
      // every ticket open downloaded and parsed it.
      .then(async buf => ({ buf, XLSX: await import('xlsx') }))
      .then(({ buf, XLSX }) => {
        if (cancelled) return;
        const wb = XLSX.read(buf, { type: 'array' });
        const firstSheet = wb.Sheets[wb.SheetNames[0]];
        const rows: string[][] = XLSX.utils.sheet_to_json(firstSheet, { header: 1, raw: false, defval: '' });
        setXlsxPreviewRows(rows.map(r => r.map(c => String(c))));
      })
      .catch(err => { if (!cancelled) setXlsxPreviewError(err.message || 'Failed to load preview'); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isXlsxPreview, previewAttach?.url]);

  // Opens the same inline preview modal the dedicated Attachments section
  // uses (image vs iframe fallback, plus a Download button) for a file
  // chip clicked inside Description or a comment -- those links previously
  // always forced a new-tab navigation straight to the raw uploaded file
  // instead of staying in the app. Derives mime from the extension the
  // same way the Attachments list already does, since inline chips only
  // carry a filename/url, not a stored mimeType.
  const openFilePreview = (url: string, name: string) => {
    // Per explicit request ("any type of files... should open"): this used
    // to only recognize image/pdf/csv/xlsx/xls, defaulting every other
    // extension (video, audio, plain text, docx, zip, ...) to generic
    // application/octet-stream -- correctly routing to the "download it"
    // fallback for genuinely unpreviewable types like docx/zip, but ALSO
    // silently doing the same for video/audio/text files the preview modal
    // can actually render natively once given the right mime.
    const mime = /\.(png|jpe?g|gif|webp|svg)$/i.test(name)
      ? `image/${name.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')}`
      : /\.pdf$/i.test(name)
      ? 'application/pdf'
      : /\.csv$/i.test(name)
      ? 'text/csv'
      : /\.xlsx$/i.test(name)
      ? XLSX_MIME
      : /\.xls$/i.test(name)
      ? XLS_MIME
      : /\.(mp4|webm|mov|m4v|ogv)$/i.test(name)
      ? `video/${name.split('.').pop()!.toLowerCase().replace('mov', 'quicktime')}`
      : /\.(mp3|wav|m4a|ogg)$/i.test(name)
      ? `audio/${name.split('.').pop()!.toLowerCase()}`
      : /\.(txt|log)$/i.test(name)
      ? 'text/plain'
      : /\.json$/i.test(name)
      ? 'application/json'
      : 'application/octet-stream';
    setPreviewAttach({ url, name, mime });
  };

  // Is current user an admin of this space?
  const isSpaceAdmin = React.useMemo(() => {
    if (!user) return false;
    // Check global role first
    if ((user as any).role === 'admin' || (user as any).role === 'ADMIN') return true;
    // Check space membership role
    const myMembership = spaceMembers.find((m: any) => {
      const memberId = m.user?.id || m.userId || m.id;
      return memberId === user.id;
    });
    if (!myMembership) return false;
    const role = (myMembership.role || '').toLowerCase();
    return role === 'admin' || role === 'administrator' || role === 'owner';
  }, [user, spaceMembers]);

  // Previously gated to admins / the current queue's own members once a ticket
  // moved to another department — anyone can edit a ticket regardless of which
  // queue currently owns it now, matching the backend PATCH endpoint.
  const canEdit = true;

  // Resolve the correct per-queue workflow URL for a ticket with current_department.
  // Checks the issue's own space first, then all loaded spaces — no type filter needed.
  const resolveQueueWorkflowHref = React.useCallback((issueSpaceKey: string, dept: string | undefined): string => {
    if (dept) {
      const keysToSearch = [issueSpaceKey, ...(spaces as any[]).map((s: any) => s.key).filter((k: string) => k !== issueSpaceKey)];
      for (const key of keysToSearch) {
        try {
          const stored = localStorage.getItem(`custom_queues_${key}`);
          if (stored) {
            const qs: any[] = JSON.parse(stored);
            const q = qs.find((q: any) => (q.name || '').toLowerCase() === dept.toLowerCase());
            if (q) return `/spaces/${key}/queue/${q.id}/workflow`;
          }
        } catch {}
      }
    }
    return `/spaces/${issueSpaceKey}/workflow`;
  }, [spaces]);

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await api.deleteIssue(issueKey);
      setShowDeleteModal(false);
      const spaceKey = currentIssue?.spaceKey || issueKey.split('-').slice(0, -1).join('-');
      if (spaceKey) {
        router.push(`/spaces/${spaceKey}`);
      } else {
        router.push('/');
      }
    } catch (e: any) {
      console.error(e);
      setDeleteError(e?.message || 'Ticket not deleted. Please try again.');
    } finally {
      setDeleting(false);
    }
  };

  // Escape closes the topmost open modal on this page (highest z-index first).
  useEffect(() => {
    const anyOpen = lightboxSrc || showDeleteModal || pendingDeptChange || deptBlockModal || worklogRequiredModal || mandatoryModal || previewAttach;
    if (!anyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (lightboxSrc) setLightboxSrc(null);
      else if (showDeleteModal) { if (!deleting) { setShowDeleteModal(false); setDeleteError(''); } }
      else if (pendingDeptChange) setPendingDeptChange(null);
      else if (deptBlockModal) setDeptBlockModal(false);
      else if (worklogRequiredModal) { if (!worklogGateSubmitting) { setWorklogRequiredModal(null); setWorklogGateError(''); } }
      else if (mandatoryModal) setMandatoryModal(null);
      else if (previewAttach) setPreviewAttach(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxSrc, showDeleteModal, deleting, pendingDeptChange, deptBlockModal, worklogRequiredModal, worklogGateSubmitting, mandatoryModal, previewAttach]);

  // router.back() assumes there's always an in-app page behind this one in
  // browser history — but opening an issue directly (email link, notification,
  // shared URL, refresh) leaves no such history, so "Back" would land
  // somewhere unrelated or force a full reload instead of returning to the
  // ticket's queue. Navigate to a known destination instead: the queue this
  // ticket's department belongs to, list caching there means it renders from
  // cache instantly rather than re-fetching.
  // Exception: when we know we arrived from the Filters page (its issue links
  // carry ?ref=filters), that's real in-app history to go back to -- using
  // the fixed dept-queue destination here instead silently discarded whatever
  // Queue/date-range/etc. filters the user had selected, landing them on an
  // unrelated unfiltered board.
  const handleBack = () => {
    if (cameFromList) {
      router.back();
      return;
    }
    const spaceKey = currentIssue?.spaceKey || issueKey.split('-').slice(0, -1).join('-');
    const dept = (currentIssue as any)?.current_department;
    if (spaceKey && dept) {
      router.push(`/spaces/${spaceKey}?queue=dept_all&dept=${encodeURIComponent(dept)}`);
    } else if (spaceKey) {
      router.push(`/spaces/${spaceKey}`);
    } else {
      router.push('/dashboard');
    }
  };

  if (issueLoadDone && !currentIssue) return (
    <div className="flex items-center justify-center h-64">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 text-2xl">{currentIssueError ? '!' : '?'}</div>
        {currentIssueError ? (
          <>
            <p className="text-base font-semibold text-gray-700">Couldn't load this ticket</p>
            <p className="text-sm text-gray-400 max-w-sm">{currentIssueError}</p>
            <div className="flex items-center gap-2 mt-1">
              <button onClick={() => loadIssue(issueKey)} className="px-4 py-1.5 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors">Retry</button>
              <button onClick={handleBack} className="px-4 py-1.5 text-sm bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200 transition-colors">Go back</button>
            </div>
          </>
        ) : (
          <>
            <p className="text-base font-semibold text-gray-700">Ticket not found</p>
            <p className="text-sm text-gray-400">The ticket <span className="font-mono font-medium text-gray-600">{issueKey}</span> does not exist or was deleted.</p>
            <button onClick={handleBack} className="mt-2 px-4 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors">Go back</button>
          </>
        )}
      </div>
    </div>
  );

  if (!currentIssue) return (
    <div className="flex items-center justify-center h-64">
      <div className="flex flex-col items-center gap-3">
        <div className="animate-spin w-8 h-8 border-[3px] border-indigo-600 border-t-transparent rounded-full" />
        <span className="text-sm text-gray-400">Loading ticket...</span>
      </div>
    </div>
  );

  const issue = currentIssue;

  // A Migration ticket's description is created as 9 fixed section headers
  // ("1. Issue Reported", "2. Error Description", ...) each followed by its
  // own free-text content, concatenated into one HTML string at creation
  // (see MIGRATION_SECTION_LABELS in CreateIssueModal.tsx). At create time
  // each heading is plain React text OUTSIDE any contentEditable region,
  // making it structurally impossible to Backspace into -- but editing the
  // description afterward loads the WHOLE thing into this one shared
  // RichTextEditor, so a Backspace at a section boundary here could merge
  // into and silently corrupt a header. Mark each header paragraph
  // contenteditable="false" while editing (same technique already used for
  // the image-remove overlay) so it becomes an atomic block no Backspace can
  // erode character-by-character, then strip that marker back out before
  // saving so the persisted HTML stays exactly as originally authored.
  const isMigrationTicket = ((issue as any)?.current_department || '').trim().toLowerCase() === 'migration';
  const MIGRATION_HEADER_RE = /<p><strong>(\d+\.\s+[^<]*)<\/strong><\/p>/g;
  const protectMigrationHeaders = (html: string): string =>
    isMigrationTicket ? html.replace(MIGRATION_HEADER_RE, '<p contenteditable="false"><strong>$1</strong></p>') : html;
  const stripMigrationHeaderProtection = (html: string): string =>
    isMigrationTicket ? html.replace(/<p contenteditable="false"><strong>/g, '<p><strong>') : html;

  // Use per-queue custom status from dept_statuses when the issue is in a queue
  // and the stored status is a custom queue status (qst_... ID) -- shared with
  // every list view via getEffectiveIssueStatus so they all agree on what's shown.
  const issueStat = getEffectiveIssueStatus(issue as any);

  // A queue's own "Worked on" list (dept_closed) already shows each ticket's
  // FROZEN per-department status/assignee snapshot (dept_statuses/dept_assignees)
  // instead of the ticket's current live state, once it's moved to a different
  // department -- e.g. Dev's list keeps showing "In Progress" for a ticket Dev
  // handed off, even after Migration resolves it. Opening that same row here
  // showed the ticket's live global status instead ("Resolved"), directly
  // contradicting the list it was just opened from. ?viewDept= (added to that
  // list's links) says which queue's perspective the viewer opened this from;
  // if that differs from the ticket's current department and a snapshot for it
  // exists, show THAT queue's own frozen status here too instead of the live one.
  //
  // Admins always get the live ticket, never a queue's frozen snapshot --
  // this used to apply to admins too (an explicit earlier decision, so an
  // admin editing from a historical view could tell it wasn't live), but
  // that confused admins who opened a ticket plainly and still landed on a
  // stale "Showing QA's own assignee" banner for a ticket that had since
  // moved to Dev (e.g. CF-34103, reached via a Filters/search link carrying
  // ?viewDept= from whatever queue was selected there, not from the admin
  // deliberately choosing to view QA's perspective). Zeroing viewDeptParam
  // here for admins neutralizes it everywhere downstream -- this banner,
  // the status/assignee snapshot substitution, and the SLA panel's own
  // viewDept prop (passed this same value) all fall back to the live state.
  const viewDeptParam = user?.role === 'admin' ? '' : (searchParams?.get('viewDept') || '');
  const currentDeptForView = ((issue as any)?.current_department || '').trim();
  const isHistoricalDeptViewBase = !!viewDeptParam && viewDeptParam.toLowerCase() !== currentDeptForView.toLowerCase();
  // Status stays disabled per the original explicit request: always show the
  // ticket's live current status here, regardless of which queue's link was
  // clicked -- the frozen-status view was confusing users who expected this
  // page to always reflect reality. The Department field alone now shows
  // where a ticket has moved to; the queue list itself (dept_closed) still
  // shows its own frozen per-department status snapshot, unaffected by this.
  const isHistoricalDeptViewForStatus = false && isHistoricalDeptViewBase;
  // Assignee re-enabled per explicit follow-up request, scoped to Assignee
  // only (Status stays live, above) -- confirmed real case: CF-33282, worked
  // by Bhuvana Mosra in QA then routed to Dev/reassigned to Hemadasu Kantam;
  // opening it via QA's own board/"Worked on" list (which already correctly
  // shows Bhuvana) landed on this page showing Hemadasu instead, contradicting
  // the queue list it was just opened from.
  //
  // EXCEPT when the viewer is a genuine member of the ticket's CURRENT
  // department queue (isCurrentDeptQueueMember) -- a real member of the
  // owning queue should always see that queue's own live state, never
  // another department's historical banner/assignee, no matter what stale
  // ?viewDept= a link they clicked happens to carry. Confirmed for real:
  // Bhuvana (a genuine QA member, not an admin) opened CF-34455 -- now
  // sitting in QA -- via a link still carrying viewDept=Dev from before the
  // handoff, and saw "Showing Dev's own assignee" instead of QA's own live
  // one, even though she's exactly the kind of QA-queue member this page
  // should treat as viewing normally. The admin-only zeroing of
  // viewDeptParam above already covers the admin case; this covers the
  // same thing for any regular member of the ticket's actual current queue.
  const isHistoricalDeptViewForAssignee = isHistoricalDeptViewBase && isCurrentDeptQueueMember !== true;
  // Admins can still edit the live ticket while viewing another queue's frozen
  // snapshot -- the read-only lock below exists so a regular user can't mistake
  // a historical snapshot for the live ticket and edit it by accident, not to
  // block someone who needs to fix the ticket regardless of which queue they
  // opened it from. The "Showing X's own..." banners stay visible either way,
  // so an editing admin still sees they're looking at a historical snapshot.
  const isHistoricalDeptView = isHistoricalDeptViewForAssignee;
  // Always false now, same precedent as isHistoricalDeptLockedForStatus
  // below (which was already fixed this same way, see its own comment) --
  // this lock was keyed purely off whether the page's ?viewDept= URL param
  // matched the ticket's live current_department, with no check for
  // whether the viewer is actually a genuine, current member of wherever
  // the ticket really is now. canEdit itself is unconditionally true for
  // any authenticated user regardless of queue membership (see its own
  // comment above) -- this lock contradicted that same governing decision
  // and blocked real queue members, not just someone browsing a stale
  // link. Confirmed for real: CF-34438, current_department "Pre-sales",
  // opened by Vignesh T -- an actual member of the Pre-sales queue --
  // showed read-only because whatever link he used carried a different
  // ?viewDept= value. The "Showing X's own assignee..." banner itself is
  // untouched and still displays correctly either way.
  const isHistoricalDeptLocked = false && isHistoricalDeptViewForAssignee && user?.role !== 'admin';
  // Status-specific counterparts to the two above -- isHistoricalDeptView/
  // isHistoricalDeptLocked got reused for the Status banner and status
  // button's own read-only lock further down, which meant a ticket opened
  // via a queue link whose ASSIGNEE differs from current (isHistoricalDeptView
  // true) locked and mislabeled the STATUS button too, even though Status
  // always shows live (isHistoricalDeptViewForStatus is permanently false,
  // above). Confirmed for real: CF-33879, opened via ?viewDept=QA, showed
  // "Showing QA's own status" on a status badge that was actually already
  // live/current, AND made the status button itself non-clickable for a
  // non-admin -- the live status value was right, the banner text and the
  // lock were both wrong. Always false/unlocked, matching
  // isHistoricalDeptViewForStatus.
  const isHistoricalDeptViewForStatusDisplay = isHistoricalDeptViewForStatus;
  const isHistoricalDeptLockedForStatus = isHistoricalDeptViewForStatus && user?.role !== 'admin';
  const historicalDeptStatuses: Record<string, any> = (issue as any)?.dept_statuses || {};
  const historicalStatusKey = Object.keys(historicalDeptStatuses).find(k => k.toLowerCase() === viewDeptParam.toLowerCase());
  const historicalStatusSnap = isHistoricalDeptViewForStatus && historicalStatusKey ? historicalDeptStatuses[historicalStatusKey] : null;
  const displayStat = historicalStatusSnap
    ? { id: historicalStatusSnap.id, name: historicalStatusSnap.name, color: resolveStatusColor(historicalStatusSnap), category: historicalStatusSnap.category }
    : issueStat;

  // Same frozen-snapshot treatment as displayStat above, but for the Assignee
  // field -- the property panel always showed the ticket's LIVE current
  // assignee here, even while viewing a "Worked on" row opened from another
  // queue. A ticket person A worked and handed off in Dev, later reassigned
  // to person B in Migration, opened from Dev's own "Worked on" list (which
  // already correctly shows A) landed on this page showing B instead --
  // directly contradicting the list it was just opened from, the same
  // "another queue's own assignee" confusion already fixed for dept_closed
  // and the Filters page. dept_assignees is this queue's own frozen record
  // of who held it while it sat here; fall back to the live assignee when no
  // snapshot exists for this dept (e.g. it was never formally assigned here).
  const historicalDeptAssignees: Record<string, any> = (issue as any)?.dept_assignees || {};
  const historicalAssigneeKey = Object.keys(historicalDeptAssignees).find(k => k.toLowerCase() === viewDeptParam.toLowerCase());
  const historicalAssigneeSnap = isHistoricalDeptView && historicalAssigneeKey ? historicalDeptAssignees[historicalAssigneeKey] : null;
  const displayAssignee = historicalAssigneeSnap?.id
    ? {
        id: historicalAssigneeSnap.id,
        firstName: historicalAssigneeSnap.firstName || (historicalAssigneeSnap.displayName || '').split(' ')[0] || '',
        lastName: historicalAssigneeSnap.lastName || (historicalAssigneeSnap.displayName || '').split(' ').slice(1).join(' ') || '',
        avatarUrl: historicalAssigneeSnap.avatarUrl || null,
      }
    : issue.assignee;

  const t = typeIcons[issue.type] || typeIcons.task;

  /** Real-time SLA breach value for "Time to First Response" / "Time to Resolution" custom fields */
  const getSLAFieldDisplayValue = (cf: any): { value: string; isBreached: boolean } | null => {
    const cfName = (cf.name || '').toLowerCase();
    const isSLARelated = cfName.includes('time to first response') || cfName.includes('time to resolution');
    if (!isSLARelated || !issue?.sla?.length) return null;
    const matchedSLA = (issue.sla as any[]).find((s: any) => {
      const sName = (s.policyName || '').toLowerCase();
      return cfName.includes('time to first response')
        ? sName.includes('time to first response')
        : sName.includes('time to resolution');
    });
    if (!matchedSLA) return null;
    const isBreached = matchedSLA.isBreached || new Date(matchedSLA.dueTime) < new Date();
    return { value: isBreached ? 'Yes' : 'No', isBreached };
  };
  const priorityMeta = getPriorityMeta(issue.priority ?? 'medium');

  // Pre-Sales-Team's own work types, replacing the normal list -- by
  // explicit request, this queue's tickets are sales activities (a demo, a
  // POC, a security assessment, ...), not engineering work. Same list as
  // CreateIssueModal's PRESALES_TEAM_WORK_TYPES; kept separately here since
  // this page has no shared import path with that modal's file for it.
  const isPreSalesTeamDept = ((issue as any)?.current_department || '').trim().toLowerCase() === 'pre-sales-team';
  const issueTypes = issue.spaceKey === 'TESTBOARD'
    ? [
        { value: 'test',           label: 'Test' },
        { value: 'task',           label: 'Task' },
        { value: 'subtask',        label: 'Subtask' },
        { value: 'story',          label: 'Story' },
        { value: 'bug',            label: 'Bug' },
        { value: 'epic',           label: 'Epic' },
        { value: 'test_set',       label: 'Test Set' },
        { value: 'test_plan',      label: 'Test Plan' },
        { value: 'test_execution', label: 'Test Execution' },
        { value: 'precondition',   label: 'Precondition' },
      ]
    : isPreSalesTeamDept
    ? [
        { value: 'demo',                            label: 'Demo' },
        { value: 'technical_discussion',            label: 'Technical Discussions' },
        { value: 'poc',                             label: 'POC' },
        { value: 'security_assessment_enterprise',  label: 'Security Assessment (Enterprise)' },
        { value: 'security_assessment_smb',         label: 'Security Assessment (SMB)' },
        { value: 'rfp_rfq',                         label: 'RFP / RFQ' },
        { value: 'feasibility_check',               label: 'Feasibility Check (New Combination / Existing Code Changes)' },
        { value: 'internal_presales_request',       label: 'Internal Presales Requests' },
      ]
    : [
        { value: 'epic',            label: 'Epic' },
        { value: 'story',           label: 'Story' },
        { value: 'task',            label: 'Task' },
        { value: 'bug',             label: 'Bug' },
        { value: 'subtask',         label: 'Subtask' },
        { value: 'service_request', label: 'Service Request' },
      ];

  const getStatusStyle = (category: string) => {
    if (category === 'done') return 'bg-emerald-600 text-white';
    if (category === 'in_progress') return 'bg-indigo-600 text-white';
    return 'bg-gray-700 text-white';
  };

  const currentStatusCategory = spaceStatuses.find(s => s.id === issueStat.id)?.category || 'todo';

  // On failure, reopen the summary editor with the typed value kept.
  const saveSummary = () => {
    const typed = editValue;
    handleUpdate('summary', typed, undefined, (err: any) => {
      setEditing('summary');
      setEditValue(typed);
      showPageMsg(`Summary not saved: ${err?.message || 'please try again.'}`);
    });
  };

  return (
    <div className="flex flex-col h-[calc(100vh-56px)] overflow-hidden bg-white">

      {/* ── Top bar: breadcrumb LEFT, action icons RIGHT ── */}
      <div className="flex items-center justify-between px-6 py-2.5 border-b border-gray-200 bg-white flex-shrink-0">
        {/* Left: Back + type icon + issue key */}
        <div className="flex items-center gap-2 text-sm">
          <button onClick={handleBack} className="flex items-center gap-1.5 text-gray-500 hover:text-indigo-600 font-medium transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
            Back
          </button>
          <span className="text-gray-300 mx-1">|</span>
          {/* Type icon inline */}
          {/* Key is plain text (selectable); only the type label/chevron opens Change type. */}
          <div className="relative flex items-center gap-1.5 px-2 py-1">
            <IssueTypeIcon type={issue.type} size={16} />
            <span className="text-gray-700 font-semibold text-sm">{issue.cfKey ?? issue.key}</span>
            <button onClick={() => setShowTypeDropdown(!showTypeDropdown)} title="Change type"
              className="flex items-center gap-1 px-1 rounded hover:bg-gray-100 transition-colors">
              <span className="text-gray-400 text-xs font-medium">
                {issueTypes.find(it => it.value === issue.type)?.label || TYPE_META[issue.type?.toLowerCase()]?.label || issue.type}
              </span>
              <ChevronDown size={11} className="text-gray-400" />
            </button>
            {showTypeDropdown && (
              <Dropdown onClose={() => setShowTypeDropdown(false)} width={isPreSalesTeamDept ? 'w-80' : 'w-44'} align="left-0">
                {issueTypes.map(it => (
                  <button key={it.value} onClick={() => handleTypeChange(it.value)}
                    className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm hover:bg-gray-50 transition-colors ${issue.type === it.value ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700'}`}>
                    <IssueTypeIcon type={it.value} size={16} />
                    {it.label}
                    {issue.type === it.value && <Check size={14} className="ml-auto text-indigo-600" />}
                  </button>
                ))}
              </Dropdown>
            )}
          </div>

          {/* ── Copy link button ── */}
          <div className="relative group">
            <button
              onClick={handleCopyLink}
              className={`p-1.5 rounded-md transition-all ${copiedLink ? 'text-green-600 bg-green-50' : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'}`}
              title="Copy link"
            >
              {copiedLink ? <Check size={14} strokeWidth={2.5} /> : <Link2 size={14} />}
            </button>
            {/* Tooltip */}
            <div className={`absolute left-1/2 -translate-x-1/2 top-full mt-1.5 px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap pointer-events-none transition-all z-50
              ${copiedLink ? 'bg-green-700 text-white opacity-100' : 'bg-gray-800 text-white opacity-0 group-hover:opacity-100'}`}>
              {copiedLink ? 'Link copied!' : 'Copy link'}
            </div>
          </div>
        </div>

        {/* Right: icon actions only */}
        <div className="flex items-center gap-0.5">
          {/* A per-queue admin (isCurrentDeptQueueAdmin) can delete this
              ticket too, scoped to just the department currently holding
              it -- by explicit request. Resync from Jira stays site-wide-
              admin only; it's unrelated to queue-level ticket deletion. */}
          {(user?.role === 'admin' || isCurrentDeptQueueAdmin) && <div className="relative">
            <button onClick={() => setShowMoreMenu(!showMoreMenu)} title="More actions" aria-label="More actions"
              className="p-2 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-all">
              <MoreHorizontal size={15} />
            </button>
            {showMoreMenu && (
              <Dropdown onClose={() => setShowMoreMenu(false)} width="w-52" align="right-0">
                {user?.role === 'admin' && (
                  <button onClick={() => { setShowMoreMenu(false); handleResyncFromJira(); }}
                    disabled={resyncingJira}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50">
                    <RefreshCw size={14} className={resyncingJira ? 'animate-spin' : ''} />
                    {resyncingJira ? 'Resyncing…' : 'Resync from Jira'}
                  </button>
                )}
                <button onClick={() => { setShowMoreMenu(false); setShowDeleteModal(true); }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-red-600 hover:bg-red-50 transition-colors">
                  <Trash2 size={14} /> Delete ticket
                </button>
              </Dropdown>
            )}
          </div>}
        </div>
      </div>

      {/* Inline page message (replaces native alert() popups) */}
      {pageMsg && (
        <div role="status" className={`flex items-center justify-between gap-3 px-6 py-1.5 text-[12.5px] border-b flex-shrink-0 ${pageMsg.tone === 'error' ? 'bg-red-50 text-red-700 border-red-100' : 'bg-emerald-50 text-emerald-700 border-emerald-100'}`}>
          <span>{pageMsg.text}</span>
          <button onClick={() => setPageMsg(null)} title="Dismiss" aria-label="Dismiss" className="p-0.5 rounded hover:bg-black/5"><X size={13} /></button>
        </div>
      )}

      {/* ── Main two-column area (both scroll independently) ──
          Real Jira stacks these vertically on mobile instead of splitting
          them side by side -- below lg this was still a flex ROW with no
          breakpoint at all, so on a ~375px phone the resizable sidebar
          (200-500px wide) squeezed the actual ticket content into an
          unusably thin sliver. flex-col below lg (content on top, sidebar
          below, both still independently scrollable within their own
          section); lg:flex-row restores the exact original side-by-side
          layout, completely unchanged, at tablet/desktop widths. */}
      <div className="flex flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        {/* ===== LEFT: Main Content — scrollable ===== */}
        <div className="flex-1 min-w-0 px-6 py-5 bg-[#FAFBFC] lg:overflow-y-auto">
          {/* Title */}
          {editing === 'summary' ? (
            <div className="flex items-start gap-2 mb-5">
              <input type="text" value={editValue} onChange={e => setEditValue(e.target.value)}
                className="flex-1 text-[20px] font-semibold border-2 border-indigo-400 rounded-lg px-4 py-2 focus:outline-none focus:ring-4 focus:ring-indigo-100 text-[#172B4D]" autoFocus
                onKeyDown={e => { if (e.key === 'Enter') saveSummary(); if (e.key === 'Escape') setEditing(null); }} />
              <button onClick={saveSummary} title="Save" aria-label="Save summary" className="p-2 text-indigo-600 hover:bg-indigo-50 rounded-lg mt-1 transition-colors"><Check size={20} /></button>
              <button onClick={() => setEditing(null)} title="Cancel" aria-label="Cancel" className="p-2 text-gray-400 hover:bg-gray-100 rounded-lg mt-1 transition-colors"><X size={20} /></button>
            </div>
          ) : (
            <h1 className="text-[20px] font-semibold text-[#172B4D] cursor-pointer hover:bg-indigo-50/50 px-2 py-1.5 -mx-2 rounded-lg transition-all mb-5 leading-snug"
              onClick={() => { setEditing('summary'); setEditValue(issue.summary); }}>
              {issue.summary}
            </h1>
          )}

          {/* Jira-style action bar */}
          <div className="flex items-center gap-1.5 mb-6 flex-wrap">
            {/* Create subtask */}
            <button
              onClick={() => { setShowSubtaskModal(true); setSubtaskSummary(''); setTimeout(() => document.querySelector<HTMLInputElement>('input[placeholder="Name this subtask"]')?.focus(), 50); }}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[13px] font-medium text-gray-600 bg-white border border-gray-300 rounded hover:bg-gray-50 hover:border-gray-400 transition-all">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-gray-500">
                <path d="M12 5v14M5 12h14"/>
              </svg>
              Create subtask
            </button>

            {/* Attach */}
            <button onClick={() => fileInputRef.current?.click()} disabled={uploadingAttachCount > 0}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[13px] font-medium text-gray-600 bg-white border border-gray-300 rounded hover:bg-gray-50 hover:border-gray-400 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
              <Paperclip size={13} className="text-gray-500" />
              Attach
            </button>
            <button onClick={() => folderInputRef.current?.click()} disabled={uploadingAttachCount > 0}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[13px] font-medium text-gray-600 bg-white border border-gray-300 rounded hover:bg-gray-50 hover:border-gray-400 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
              <FolderUp size={13} className="text-gray-500" />
              Attach folder
            </button>
            {uploadingAttachCount > 0 && (
              <span className="text-[12px] text-gray-500 italic">Uploading {uploadingAttachCount} file{uploadingAttachCount > 1 ? 's' : ''}…</span>
            )}
            {attachUploadError && uploadingAttachCount === 0 && (
              <span className="inline-flex items-center gap-1 text-[12px] text-red-600">
                {attachUploadError}
                <button onClick={() => setAttachUploadError('')} title="Dismiss" aria-label="Dismiss" className="p-0.5 rounded hover:bg-red-50"><X size={12} /></button>
              </span>
            )}
            <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleUpload} />
            {/* webkitdirectory isn't in React's DOM typings — spread it in untyped
                so the OS folder picker (not just multi-file select) actually opens. */}
            <input ref={folderInputRef} type="file" multiple className="hidden" onChange={handleUpload} {...({ webkitdirectory: '' } as any)} />
          </div>

          {/* Reporter Line */}
          {issue.reporter && (
            <div className="flex items-center gap-3 mb-6">
              <div className="w-9 h-9 rounded-full bg-gray-200 flex items-center justify-center text-gray-600 text-xs font-semibold flex-shrink-0">
                {getInitials(issue.reporter.firstName, issue.reporter.lastName)}
              </div>
              <div>
                <span className="text-sm font-semibold text-gray-900">{issue.reporter.firstName} {issue.reporter.lastName}</span>
                <span className="text-sm text-gray-400 ml-1.5">created this ticket {formatJiraDateTime(issue.createdAt)}</span>
              </div>
            </div>
          )}

          {/* Description Section */}
          <div className="mb-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-[12px] font-semibold text-[#6B778C] uppercase tracking-wider">Description</h3>
            </div>
            {editing === 'description' ? (
              <div>
                <RichTextEditor
                  value={editValue}
                  onChange={setEditValue}
                  placeholder="Add a description... (paste or drag images, use toolbar to format)"
                  minHeight="180px"
                  members={allMembers}
                  onUploadingChange={setIsUploadingDescription}
                />
                <div className="flex gap-2 mt-2">
                  <button onClick={() => {
                    // Same defense-in-depth as handleAddComment/handleSubmitReply --
                    // the button's own disabled={isUploadingDescription} should
                    // already prevent this, but the comment-save paths proved that
                    // alone wasn't always enough in practice (CF-34455), and this
                    // is the exact same class of bug (6 descriptions found stuck
                    // the same way).
                    if (isUploadingDescription) return;
                    if (HAS_PENDING_UPLOAD_PLACEHOLDER.test(editValue)) { setDescriptionError('An image is still uploading — wait for it to finish before saving.'); return; }
                    setDescriptionError('');
                    const typed = editValue;
                    const nextDescription = stripMigrationHeaderProtection(typed);
                    // Nothing visible changed: just close the editor.
                    if (visibleContentOf(nextDescription) === visibleContentOf(issue.description || '')) { setEditing(null); return; }
                    // On failure, reopen the editor with the edited text kept.
                    handleUpdate('description', nextDescription, undefined, (err: any) => {
                      setEditing('description');
                      setEditValue(typed);
                      setDescriptionError(`Description not saved: ${err?.message || 'check your connection and click Save again.'}`);
                    });
                  }} disabled={isUploadingDescription}
                    className="bg-blue-600 text-white text-[13px] font-medium px-4 py-1.5 rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                    {isUploadingDescription ? 'Uploading…' : 'Save'}
                  </button>
                  <button onClick={() => { setEditing(null); setDescriptionError(''); }}
                    className="text-[13px] text-gray-600 px-4 py-1.5 rounded border border-gray-200 hover:bg-gray-50 transition-colors">Cancel</button>
                </div>
                {descriptionError && <p className="text-[12px] text-red-600 mt-1.5">{descriptionError}</p>}
              </div>
            ) : (
              /* VIEW MODE — rendered HTML, text-cursor so user can select/copy text.
                 Links ALWAYS open in a new tab; double-click enters edit mode. */
              issue.description ? (() => {
                const isHtml = /<[a-z][\s\S]*>/i.test(issue.description);
                // Convert plain text to formatted HTML if it has === sections or is long plain text
                const renderHtml = isHtml ? linkifyHtml(issue.description) : (() => {
                  let t = issue.description;
                  // === Section Name === → bold header
                  t = t.replace(/={3,}\s*([^=]+?)\s*={3,}/g, '<h4 style="font-weight:700;margin:12px 0 4px;color:#374151;border-bottom:1px solid #e5e7eb;padding-bottom:2px;">$1</h4>');
                  // Auto-link URLs
                  t = t.replace(/(https?:\/\/[^\s<>"')\]]+)/g, url => {
                    const clean = url.replace(/[.,;!?]+$/, '');
                    return `<a href="${clean}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;">${clean}</a>`;
                  });
                  // Line breaks to <br>
                  t = t.replace(/\n/g, '<br/>');
                  return sanitizeForDisplay(t, TICKET_HTML);
                })();
                return (
                /<[a-z][\s\S]*>/i.test(renderHtml) ? (
                <div
                  className="rich-html-content text-[14px] text-[#172B4D] px-3 py-2.5 rounded border border-transparent hover:border-gray-200 min-h-[40px] leading-relaxed cursor-pointer break-words
                    [&_*]:![float:none]
                    [&_h2]:font-bold [&_h2]:text-base [&_h2]:mt-2 [&_h2]:mb-1
                    [&_h3]:font-bold [&_h3]:text-sm  [&_h3]:mt-2 [&_h3]:mb-1
                    [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1
                    [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-1
                    [&_blockquote]:border-l-4 [&_blockquote]:border-gray-300 [&_blockquote]:pl-3 [&_blockquote]:text-gray-500 [&_blockquote]:italic
                    [&_pre]:bg-gray-100 [&_pre]:!text-slate-800 [&_pre_*]:!text-slate-800 [&_pre]:rounded [&_pre]:px-2 [&_pre]:py-1 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:overflow-x-auto
                    [&_code]:bg-slate-100 [&_code]:!text-slate-800 [&_code]:rounded [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs
                    [&_img]:max-w-full [&_img]:rounded [&_img]:my-1
                    [&_a]:text-blue-600 [&_a]:underline [&_a]:cursor-pointer [&_a]:hover:text-blue-800
                    [&_p]:mb-2 [&_p:last-child]:mb-0
                    [&_table]:border-collapse [&_td]:border [&_td]:border-gray-200 [&_td]:px-2 [&_td]:py-1
                    [&_hr]:border-gray-200 [&_hr]:my-2"
                  onClick={(e) => {
                    const target = e.target as HTMLElement;
                    const anchor = target.closest('a') as HTMLAnchorElement | null;
                    if (anchor) {
                      e.preventDefault();
                      const href = anchor.getAttribute('href');
                      if (href && href !== '#') {
                        // Uploaded file chip (RichTextEditor stamps data-filename on
                        // these, never on a plain pasted/typed link) -- open the
                        // shared in-app preview instead of navigating away to the
                        // raw file URL in a new tab.
                        const filename = anchor.getAttribute('data-filename');
                        if (filename) openFilePreview(href, filename);
                        else window.open(href, '_blank', 'noopener,noreferrer');
                      }
                      return;
                    }
                    if (target.tagName === 'IMG') {
                      const src = (target as HTMLImageElement).src;
                      if (src) setLightboxSrc(src);
                      return;
                    }
                    // Selecting text to copy shouldn't flip into edit mode.
                    if ((window.getSelection()?.toString() || '').trim()) return;
                    setEditing('description'); setEditValue(protectMigrationHeaders(issue.description || ''));
                  }}
                  dangerouslySetInnerHTML={{ __html: renderHtml }}
                />
                ) : (
                <div
                  className="rich-html-content text-[14px] text-[#172B4D] px-3 py-2.5 rounded border border-transparent hover:border-gray-200 min-h-[40px] leading-relaxed cursor-pointer break-words"
                  dangerouslySetInnerHTML={{ __html: renderHtml }}
                  onClick={() => { if ((window.getSelection()?.toString() || '').trim()) return; setEditing('description'); setEditValue(protectMigrationHeaders(issue.description || '')); }}
                />
                )
                );
              })() : (
                <div
                  className="text-[13px] text-gray-400 cursor-pointer px-3 py-2.5 rounded border border-dashed border-gray-200 hover:border-blue-300 hover:bg-blue-50/30 min-h-[56px] flex items-center transition-colors"
                  onClick={() => { setEditing('description'); setEditValue(''); }}
                >
                  Click to add a description...
                </div>
              )
            )}
          </div>


          {/* ── Subtasks (Child Issues) ── */}
          <div className="mb-7">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <GitBranch size={14} className="text-indigo-500" />
                <h3 className="text-[13px] font-bold text-gray-900 uppercase tracking-wide">Subtasks</h3>
                {issue.children && issue.children.length > 0 && (
                  <span className="text-xs text-gray-400 font-medium bg-gray-100 px-2 py-0.5 rounded-full">{issue.children.length}</span>
                )}
              </div>
              <button
                onClick={() => { setShowSubtaskModal(true); setSubtaskSummary(''); }}
                className="w-6 h-6 rounded flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors"
                title="Create subtask"
              >
                <Plus size={15} />
              </button>
            </div>

            {/* Subtask rows */}
            {issue.children && issue.children.length > 0 && (
              <div className="border border-gray-200 rounded-xl overflow-hidden shadow-sm mb-2">
                {issue.children.map((child, idx) => (
                  <Link key={child.id} href={`/issues/${child.cfKey ?? child.key}`}
                    className={`flex items-center gap-3 px-4 py-2.5 hover:bg-indigo-50/40 transition-colors ${idx > 0 ? 'border-t border-gray-100' : ''}`}>
                    <IssueTypeIcon type={child.type || 'subtask'} size={15} />
                    <PriorityIcon priority={child.priority || 'medium'} size={13} />
                    <span className="text-sm text-indigo-600 font-semibold shrink-0">{child.cfKey ?? child.key}</span>
                    <span className="text-sm text-gray-700 flex-1 truncate">{child.summary}</span>
                    {(child as any).sanityBugType && (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 border ${(child as any).sanityBugType === 'blocker' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-gray-50 text-gray-600 border-gray-200'}`}
                        title={(child as any).sanityBugType === 'blocker' ? 'Sanity Blocker — pauses the Sanity QA clock while open' : 'Sanity Non-Blocker — does not pause the Sanity QA clock'}
                      >
                        {(child as any).sanityBugType === 'blocker' ? 'Blocker' : 'Non-Blocker'}
                      </span>
                    )}
                    {/* A subtask is locked to whichever department created it
                        (see jira-pg-api.ts's dept-handoff subtask guard) --
                        show that team here so it stays clear who owns it even
                        if the parent later moves to a different department. */}
                    {(child as any).currentDepartment && (
                      <span
                        className="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 flex items-center gap-1"
                        style={{ backgroundColor: getDeptColor((child as any).currentDepartment) + '20', color: getDeptColor((child as any).currentDepartment) }}
                        title={`Created for ${(child as any).currentDepartment}`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: getDeptColor((child as any).currentDepartment) }} />
                        {(child as any).currentDepartment}
                      </span>
                    )}
                    {child.assignee && (
                      <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0" style={{ backgroundColor: getAvatarColor(child.assignee.id) }}>
                        {getInitials(child.assignee.firstName, child.assignee.lastName)}
                      </div>
                    )}
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded shrink-0" style={{ backgroundColor: resolveStatusColor(child.status) + '25', color: resolveStatusColor(child.status) }}>{child.status.name}</span>
                  </Link>
                ))}
              </div>
            )}

            {/* Inline create input */}
            {showSubtaskModal && (
              <div className="border border-blue-400 rounded-xl overflow-hidden shadow-sm ring-2 ring-blue-100">
                <div className="flex items-center gap-2 px-3 py-2.5 bg-white">
                  <IssueTypeIcon type={subtaskType} size={15} />
                  <input
                    autoFocus
                    value={subtaskSummary}
                    onChange={e => setSubtaskSummary(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && subtaskSummary.trim()) handleCreateSubtask();
                      if (e.key === 'Escape') { setShowSubtaskModal(false); setSubtaskSummary(''); setSubtaskError(''); }
                    }}
                    placeholder="Name this subtask"
                    className="flex-1 text-[13px] text-gray-800 placeholder-gray-400 outline-none bg-transparent"
                  />
                  {/* Type selector */}
                  <div className="flex items-center gap-1 text-[12px] text-gray-500 border border-gray-200 rounded px-2 py-1 bg-gray-50 select-none">
                    <IssueTypeIcon type="subtask" size={12} />
                    <span>Subtask</span>
                  </div>
                  {parentIsSanity && (
                    <select
                      value={subtaskBugType}
                      onChange={e => { setSubtaskBugType(e.target.value as any); setSubtaskError(''); }}
                      className={`text-[12px] border rounded px-2 py-1 bg-white outline-none ${subtaskBugType ? 'border-gray-200 text-gray-700' : subtaskError ? 'border-red-400 ring-2 ring-red-100 text-red-700' : 'border-amber-300 text-amber-700'}`}
                      title="Sanity Bug Type — a Blocker pauses this ticket's Sanity QA clock"
                    >
                      <option value="">Sanity Bug Type…</option>
                      <option value="blocker">Sanity Blocker</option>
                      <option value="non_blocker">Sanity Non-Blocker</option>
                    </select>
                  )}
                  {/* Enter icon */}
                  <button
                    onClick={handleCreateSubtask}
                    disabled={!subtaskSummary.trim() || subtaskSaving}
                    className="w-7 h-7 flex items-center justify-center rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 transition-colors"
                    title="Create (Enter)"
                  >
                    {subtaskSaving
                      ? <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      : <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>
                    }
                  </button>
                </div>
                <div className="flex items-center justify-end gap-3 px-3 py-1.5 bg-gray-50 border-t border-gray-100">
                  {subtaskError && <span className="text-[12px] text-red-600 mr-auto">{subtaskError}</span>}
                  <button
                    onClick={() => { setShowSubtaskModal(false); setSubtaskSummary(''); setSubtaskError(''); }}
                    className="text-[12px] text-gray-500 hover:text-gray-800 transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Linked Work Items — Jira style */}
          {(() => {
            const handleAddLink = async () => {
              if (!linkTarget.trim() || linkSaving) return;
              setLinkSaving(true);
              setLinkError('');
              try {
                await api.addIssueLink(issue.key, { targetKey: linkTarget.trim().toUpperCase(), linkType });
                setLinkTarget(''); setShowLinkForm(false); setLinkSearchDone(false); loadIssue(issueKey);
              } catch (e: any) { setLinkError(e?.message || 'Link not added. Please try again.'); }
              finally { setLinkSaving(false); }
            };
            // Enter only submits for an exact key match among the results (or a
            // result already picked), never for half-typed search text.
            const handleLinkEnter = () => {
              const typed = linkTarget.trim().toUpperCase();
              if (!typed) return;
              const exact = linkSearchResults.find((r: any) => String(r.cfKey ?? r.key).toUpperCase() === typed || String(r.key).toUpperCase() === typed);
              const alreadyPicked = !showLinkDropdown && linkSearchResults.length === 0 && /^[A-Z][A-Z0-9_]*-\d+$/.test(typed);
              if (exact || alreadyPicked) { setShowLinkDropdown(false); handleAddLink(); }
              else if (linkSearchResults.length === 1) { setLinkTarget(linkSearchResults[0].cfKey ?? linkSearchResults[0].key); setLinkSearchResults([]); setShowLinkDropdown(false); }
              else setLinkError('Pick a ticket from the list, or type its full key (e.g. CF-123).');
            };
            const unlink = async (linkId: string) => {
              setUnlinkingId(linkId);
              setLinkError('');
              try { await api.deleteIssueLink(linkId); setPendingUnlinkId(null); loadIssue(issueKey); }
              catch (e: any) { setLinkError(e?.message || 'Link not removed. Please try again.'); }
              finally { setUnlinkingId(null); }
            };

            const grouped: Record<string, any[]> = {};
            (issue.links || []).forEach(link => {
              const t = link.type || 'related';
              if (!grouped[t]) grouped[t] = [];
              grouped[t].push(link);
            });

            const linkTypeLabels: Record<string, string> = {
              blocks: 'blocks', is_blocked_by: 'is blocked by',
              relates_to: 'relates to', duplicates: 'duplicates',
              is_duplicated_by: 'is duplicated by', related: 'relates to',
            };

            const hasLinks = (issue.links || []).length > 0;

            return (
              <div className="mb-7">
                {/* Header */}
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[13px] font-bold text-gray-900">Linked work items</h3>
                    {hasLinks && <span className="text-xs text-gray-400 font-medium bg-gray-100 px-2 py-0.5 rounded-full">{issue.links!.length}</span>}
                  </div>
                  <button onClick={() => setShowLinkForm(v => !v)}
                    className={`p-1.5 rounded-lg transition-all ${showLinkForm ? 'bg-indigo-100 text-indigo-600' : 'hover:bg-gray-100 text-gray-400 hover:text-gray-600'}`}
                    title="Add link">
                    <Plus size={15} />
                  </button>
                </div>

                {/* Add Link Form */}
                {showLinkForm && (
                  <div className="mb-4 bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-3">
                    <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Add link</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-[11px] font-semibold text-gray-500 mb-1 block">Link type</label>
                        <select value={linkType} onChange={e => setLinkType(e.target.value)}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-400 bg-white">
                          <option value="blocks">blocks</option>
                          <option value="is_blocked_by">is blocked by</option>
                          <option value="relates_to">relates to</option>
                          <option value="duplicates">duplicates</option>
                          <option value="is_duplicated_by">is duplicated by</option>
                        </select>
                      </div>
                      <div className="relative">
                        <label className="text-[11px] font-semibold text-gray-500 mb-1 block">Search tickets</label>
                        <input value={linkTarget} onChange={e => {
                          const q = e.target.value;
                          setLinkTarget(q);
                          setLinkError('');
                          setLinkSearchDone(false);
                          setShowLinkDropdown(true);
                          if (linkSearchRef.current) clearTimeout(linkSearchRef.current);
                          if (!q.trim()) { setLinkSearchResults([]); setLinkSearching(false); return; }
                          setLinkSearching(true);
                          linkSearchRef.current = setTimeout(async () => {
                            try {
                              const res = await api.getIssues({ q: q.trim(), limit: '8' });
                              setLinkSearchResults((res.issues || []).filter((i: any) => i.key !== issueKey));
                            } catch { setLinkSearchResults([]); }
                            setLinkSearching(false);
                            setLinkSearchDone(true);
                          }, 300);
                        }}
                          placeholder="Search by key or title…"
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-400"
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleLinkEnter(); } if (e.key === 'Escape') { setShowLinkDropdown(false); setShowLinkForm(false); setLinkError(''); } }}
                          onBlur={() => setTimeout(() => setShowLinkDropdown(false), 200)}
                          autoComplete="off"
                        />
                        {showLinkDropdown && (linkSearching || linkSearchResults.length > 0 || (linkSearchDone && !!linkTarget.trim())) && (
                          <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-xl z-50 max-h-52 overflow-y-auto">
                            {linkSearching ? (
                              <div className="px-4 py-3 text-[12px] text-gray-400">Searching…</div>
                            ) : linkSearchResults.length === 0 ? (
                              <div className="px-4 py-3 text-[12px] text-gray-400">No tickets found</div>
                            ) : linkSearchResults.map((r: any) => (
                              <button key={r.key} onMouseDown={() => { setLinkTarget(r.cfKey ?? r.key); setLinkSearchResults([]); setShowLinkDropdown(false); setLinkSearchDone(false); setLinkError(''); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2.5 hover:bg-blue-50 text-left transition-colors">
                                <span className="font-mono text-[11px] font-bold text-blue-600 flex-shrink-0">{r.cfKey ?? r.key}</span>
                                <span className="text-[12.5px] text-gray-700 truncate">{r.summary}</span>
                                <StatusBadge status={r.status} size="xs" className="ml-auto flex-shrink-0" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={handleAddLink} disabled={!linkTarget.trim() || linkSaving}
                        className="px-4 py-1.5 bg-indigo-600 text-white text-sm font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-all">
                        {linkSaving ? 'Saving…' : 'Save'}
                      </button>
                      <button onClick={() => { setShowLinkForm(false); setLinkTarget(''); setLinkError(''); setLinkSearchDone(false); }}
                        className="px-4 py-1.5 bg-white border border-gray-200 text-gray-600 text-sm font-semibold rounded-lg hover:bg-gray-50 transition-all">
                        Cancel
                      </button>
                    </div>
                    {linkError && <p className="text-[12px] text-red-600">{linkError}</p>}
                  </div>
                )}

                {/* Grouped link rows */}
                {hasLinks && (
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    {Object.entries(grouped).map(([type, links], gi) => (
                      <div key={type} className={gi > 0 ? 'border-t border-gray-100' : ''}>
                        {/* Group label */}
                        <div className="px-4 py-2 bg-gray-50 border-b border-gray-100">
                          <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                            {linkTypeLabels[type] || type.replace(/_/g, ' ')}
                          </span>
                        </div>
                        {/* Issue rows */}
                        {links.map((link, idx) => {
                          const li = link.target?.key === issue.key ? link.source : link.target;
                          if (!li) return null;
                          const lt = typeIcons[li.type] || typeIcons.task;
                          const pm = getPriorityMeta(li.priority || 'medium');
                          return (
                            <div key={link.id}
                              className={`flex items-center gap-3 px-4 py-2.5 hover:bg-indigo-50/40 transition-colors group ${idx > 0 ? 'border-t border-gray-50' : ''}`}>
                              {/* Type icon */}
                              <span className="flex-shrink-0 text-base" style={{ color: lt.color }} title={li.type}>{lt.icon}</span>
                              {/* Issue key -- a plain <a>, not Next's <Link>, deliberately: clicking a
                                  Link here to another /issues/[issueKey] route (the exact same dynamic
                                  segment as the page already mounted on) silently did nothing at all --
                                  no URL change, no network request, no error -- leaving the user stuck
                                  on a page that looked unresponsive. A real anchor forces an actual
                                  browser navigation, which reliably loads the target ticket every time,
                                  at the minor cost of a full page load instead of an instant client
                                  transition. */}
                              <a href={`/issues/${li.cfKey ?? li.key}`}
                                className="text-sm font-bold text-indigo-600 hover:text-indigo-800 hover:underline flex-shrink-0 transition-colors">
                                {li.cfKey ?? li.key}
                              </a>
                              {/* Summary */}
                              <span className="text-sm text-gray-700 flex-1 truncate">{li.summary}</span>
                              {/* Status badge */}
                              {li.status && (
                                <StatusBadge status={li.status} className="flex-shrink-0" />
                              )}
                              {/* Priority icon */}
                              <span className="flex-shrink-0 opacity-60">
                                <PriorityIcon priority={li.priority || 'medium'} size={13} />
                              </span>
                              {/* Unlink: always faintly visible, confirmed inline */}
                              {pendingUnlinkId === link.id ? (
                                <span className="flex items-center gap-1.5 flex-shrink-0 text-[12px]">
                                  <span className="text-gray-600">Remove link?</span>
                                  <button onClick={() => unlink(link.id)} disabled={unlinkingId === link.id}
                                    className="font-semibold text-red-600 hover:underline disabled:opacity-50">
                                    {unlinkingId === link.id ? 'Removing…' : 'Yes'}
                                  </button>
                                  <button onClick={() => setPendingUnlinkId(null)} disabled={unlinkingId === link.id}
                                    className="text-gray-500 hover:underline">No</button>
                                </span>
                              ) : (
                                <button
                                  onClick={() => { setPendingUnlinkId(link.id); setLinkError(''); }}
                                  className="opacity-40 group-hover:opacity-100 p-1.5 rounded hover:bg-red-50 text-gray-400 hover:text-red-500 transition-all flex-shrink-0"
                                  title="Remove link" aria-label="Remove link">
                                  <X size={14} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}

                {linkError && !showLinkForm && <p className="text-[12px] text-red-600 mt-1.5 px-1">{linkError}</p>}
                {!hasLinks && !showLinkForm && (
                  <div className="text-sm text-gray-400 italic px-1">No linked tickets yet.</div>
                )}
              </div>
            );
          })()}

          {/* Attachments Section */}
          {issue.attachments && issue.attachments.length > 0 && (
            <div className="mb-7">
              <div className="flex items-center gap-2 mb-3">
                <Paperclip size={14} className="text-indigo-500" />
                <h3 className="text-[13px] font-bold text-gray-900 uppercase tracking-wide">Attachments</h3>
                <span className="text-xs text-gray-400 font-medium bg-gray-100 px-2 py-0.5 rounded-full">{issue.attachments.length}</span>
              </div>
              <div className="flex flex-wrap gap-3">
                {issue.attachments.map((a: any) => {
                  const isImage = a.mimeType?.startsWith('image/') || /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(a.originalName || '');
                  const handleOpen = (e: React.MouseEvent) => {
                    e.preventDefault();
                    // CSV/XLSX/XLS always win over a.mimeType -- uploads commonly land
                    // as a generic "application/octet-stream" or (for a real .xlsx)
                    // the legacy "application/vnd.ms-excel" stored type, which would
                    // otherwise fall through to the no-inline-preview branch below
                    // instead of the table view.
                    const mime = /\.csv$/i.test(a.originalName || '')
                      ? 'text/csv'
                      : /\.xlsx$/i.test(a.originalName || '')
                      ? XLSX_MIME
                      : /\.xls$/i.test(a.originalName || '')
                      ? XLS_MIME
                      : a.mimeType || (a.originalName?.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
                    let url = a.url || '';
                    if (url.startsWith('data:')) {
                      try {
                        const b64 = url.split(',')[1];
                        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
                        url = URL.createObjectURL(new Blob([bytes], { type: mime }));
                      } catch { /* keep original */ }
                    }
                    setPreviewAttach({ url, name: a.originalName || 'attachment', mime });
                  };
                  return isImage ? (
                    <button key={a.id} onClick={handleOpen}
                      className="block rounded-xl overflow-hidden border border-gray-200 hover:border-indigo-300 shadow-sm transition-all group text-left">
                      <img src={a.url} alt={a.originalName} className="w-32 h-24 object-cover group-hover:opacity-90 transition-opacity" onError={(e) => { (e.target as HTMLImageElement).style.display='none'; }} />
                      <div className="px-2 py-1 bg-white text-[10px] text-gray-500 truncate max-w-[128px]" title={a.originalName}>{a.originalName}</div>
                    </button>
                  ) : (
                    <button key={a.id} onClick={handleOpen}
                      className="flex items-center gap-2.5 px-4 py-2.5 bg-white border border-gray-200 rounded-xl hover:bg-indigo-50 hover:border-indigo-200 transition-all text-sm shadow-sm group">
                      <Paperclip size={14} className="text-gray-400 group-hover:text-indigo-500 transition-colors flex-shrink-0" />
                      <span className="text-indigo-600 font-medium truncate max-w-[180px]" title={a.originalName}>{a.originalName}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inline file preview modal -- shared by the dedicated Attachments
              list above and any uploaded-file chip clicked inside Description
              or a comment (see openFilePreview), so it has to render
              regardless of whether this ticket has any dedicated attachments
              of its own. */}
          {previewAttach && (
            <div className="fixed inset-0 z-[300] flex flex-col bg-black/80" onClick={() => setPreviewAttach(null)}>
              <div className="flex items-center justify-between px-5 py-3 bg-gray-900 flex-shrink-0" onClick={e => e.stopPropagation()}>
                <div className="flex items-center gap-3">
                  <Paperclip size={15} className="text-gray-400" />
                  <span className="text-white text-sm font-medium truncate max-w-[400px]">{previewAttach.name}</span>
                </div>
                <div className="flex items-center gap-2">
                  <a href={previewAttach.url} download={previewAttach.name}
                    className="px-3 py-1.5 text-xs text-gray-300 hover:text-white border border-gray-600 hover:border-gray-400 rounded-md transition-colors"
                    onClick={e => e.stopPropagation()}>
                    Download
                  </a>
                  <button onClick={() => setPreviewAttach(null)}
                    className="px-3 py-1.5 text-xs text-gray-300 hover:text-white border border-gray-600 hover:border-gray-400 rounded-md transition-colors">
                    ✕ Close
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-hidden" onClick={e => e.stopPropagation()}>
                {previewAttach.mime.startsWith('image/') ? (
                  <div className="w-full h-full flex items-center justify-center p-6">
                    <img src={previewAttach.url} alt={previewAttach.name} className="max-w-full max-h-full object-contain rounded-lg shadow-2xl" />
                  </div>
                ) : previewAttach.mime === 'application/pdf' ? (
                  <iframe src={previewAttach.url} className="w-full h-full border-0" title={previewAttach.name} />
                ) : previewAttach.mime === 'text/csv' ? (
                  <div className="w-full h-full overflow-auto bg-white p-4">
                    {csvPreviewError ? (
                      <p className="text-sm text-red-600">{csvPreviewError}</p>
                    ) : !csvPreviewRows ? (
                      <p className="text-sm text-gray-400">Loading preview…</p>
                    ) : csvPreviewRows.length === 0 ? (
                      <p className="text-sm text-gray-400">This file is empty.</p>
                    ) : (
                      <table className="text-[12px] border-collapse">
                        <thead>
                          <tr>
                            {csvPreviewRows[0].map((cell, i) => (
                              <th key={i} className="border border-gray-200 bg-gray-50 px-2 py-1 text-left font-semibold text-gray-700 whitespace-nowrap sticky top-0">{cell}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {csvPreviewRows.slice(1).map((r, ri) => (
                            <tr key={ri} className="hover:bg-gray-50">
                              {r.map((cell, ci) => (
                                <td key={ci} className="border border-gray-200 px-2 py-1 text-gray-600 whitespace-nowrap">{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ) : previewAttach.mime.startsWith('video/') ? (
                  <div className="w-full h-full flex items-center justify-center p-6 bg-black">
                    <video src={previewAttach.url} controls autoPlay={false} className="max-w-full max-h-full" />
                  </div>
                ) : previewAttach.mime.startsWith('audio/') ? (
                  <div className="w-full h-full flex items-center justify-center p-6">
                    <audio src={previewAttach.url} controls className="w-full max-w-md" />
                  </div>
                ) : previewAttach.mime === 'text/plain' || previewAttach.mime === 'application/json' ? (
                  <iframe src={previewAttach.url} className="w-full h-full border-0 bg-white" title={previewAttach.name} />
                ) : isXlsxPreview ? (
                  <div className="w-full h-full overflow-auto bg-white p-4">
                    {xlsxPreviewError ? (
                      <p className="text-sm text-red-600">{xlsxPreviewError}</p>
                    ) : !xlsxPreviewRows ? (
                      <p className="text-sm text-gray-400">Loading preview…</p>
                    ) : xlsxPreviewRows.length === 0 ? (
                      <p className="text-sm text-gray-400">This file is empty.</p>
                    ) : (
                      <table className="text-[12px] border-collapse">
                        <thead>
                          <tr>
                            {xlsxPreviewRows[0].map((cell, i) => (
                              <th key={i} className="border border-gray-200 bg-gray-50 px-2 py-1 text-left font-semibold text-gray-700 whitespace-nowrap sticky top-0">{cell}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {xlsxPreviewRows.slice(1).map((r, ri) => (
                            <tr key={ri} className="hover:bg-gray-50">
                              {r.map((cell, ci) => (
                                <td key={ci} className="border border-gray-200 px-2 py-1 text-gray-600 whitespace-nowrap">{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-gray-400">
                    <Paperclip size={28} />
                    {/* Word/PowerPoint/zip/etc. -- browsers genuinely can't
                        render these inline no matter what headers say (that's
                        not a framing/permission issue like the PDF/image one
                        was, it's a real rendering-capability gap), so download
                        is the correct outcome here, not a bug. Naming the file
                        type explicitly (from the extension, since mimeType is
                        often just generic octet-stream) so this doesn't read
                        as an unexplained dead end. */}
                    <p className="text-sm">
                      {(previewAttach.name.split('.').pop() || '').toUpperCase() || 'This'} files can't be previewed in the browser — download it to open.
                    </p>
                    <a href={previewAttach.url} download={previewAttach.name}
                      className="px-3 py-1.5 text-xs text-white bg-indigo-600 hover:bg-indigo-700 rounded-md transition-colors">
                      Download {previewAttach.name}
                    </a>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── TESTBOARD: Test Details (Jira Xray-style layout) ── */}
          {issue.spaceKey === 'TESTBOARD' && (() => {
            const testTabs = ['Test details', 'Preconditions', 'Test Sets', 'Test Plans', 'Test Runs'];
            const activeTestTab = (issue as any).__testTab || 'Test details';
            // Use real Xray steps if available, otherwise fall back to description lines
            const realSteps: Array<{index:number; action:string; data:string; expectedResult:string; comments:string}> = (issue as any).testSteps || [];
            const descText: string = issue.description || '';
            const stepLines = descText.split('\n').filter((l: string) => l.trim());
            return (
              <div className="mt-6">
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  {/* Header */}
                  <div className="bg-gray-50 px-4 py-2.5 border-b border-gray-200 flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-gray-700">Test details</span>
                    <button className="text-gray-400 hover:text-gray-600 text-[18px] leading-none">···</button>
                  </div>
                  {/* Tabs */}
                  <div className="flex items-center border-b border-gray-200 bg-white px-2">
                    {testTabs.map(tab => (
                      <button key={tab}
                        className={`px-3 py-2.5 text-[12px] font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
                          activeTestTab === tab
                            ? 'border-blue-600 text-blue-600'
                            : 'border-transparent text-gray-500 hover:text-gray-700'
                        }`}>
                        {tab}
                      </button>
                    ))}
                  </div>

                  {/* Test details tab content */}
                  <div className="p-4">
                    {/* Test Type row */}
                    <div className="flex items-center gap-3 mb-4">
                      <label className="text-[12px] text-gray-500 w-24 flex-shrink-0">Test Type</label>
                      <div className="flex items-center gap-1 border border-gray-300 rounded px-2 py-1 bg-white min-w-[120px]">
                        <span className="text-[12px] text-gray-700">Manual</span>
                        <svg className="ml-auto w-3 h-3 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                      </div>
                    </div>

                    {/* Toolbar */}
                    <div className="flex items-center justify-between mb-2 gap-2">
                      <div className="flex items-center gap-1">
                        <button className="p-1.5 rounded hover:bg-gray-100 text-gray-400">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <button className="text-[12px] bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700 flex items-center gap-1">
                          <span>+ Add Step</span>
                        </button>
                        <button className="text-[12px] border border-gray-300 text-gray-600 px-3 py-1 rounded hover:bg-gray-50">Import</button>
                        <button className="text-[12px] border border-gray-300 text-gray-600 px-3 py-1 rounded hover:bg-gray-50">Export</button>
                      </div>
                    </div>

                    {/* Steps table */}
                    <div className="border border-gray-200 rounded overflow-hidden">
                      {/* Table header */}
                      <div className="grid grid-cols-[32px_1fr_1fr_1fr] bg-gray-50 border-b border-gray-200">
                        <div className="px-2 py-2 text-[11px] font-semibold text-gray-500 border-r border-gray-200">#</div>
                        <div className="px-3 py-2 text-[11px] font-semibold text-gray-500 border-r border-gray-200">Action</div>
                        <div className="px-3 py-2 text-[11px] font-semibold text-gray-500 border-r border-gray-200">Data</div>
                        <div className="px-3 py-2 text-[11px] font-semibold text-gray-500">Expected Result</div>
                      </div>
                      {/* Real Xray steps */}
                      {realSteps.length > 0 ? realSteps.map((step) => (
                        <div key={step.index} className="border-b border-gray-100 last:border-0">
                          <div className="grid grid-cols-[32px_1fr_1fr_1fr] hover:bg-gray-50 group">
                            <div className="px-2 py-2.5 text-[12px] font-semibold text-gray-500 border-r border-gray-100 flex items-start justify-center">{step.index}</div>
                            <div className="px-3 py-2.5 text-[12px] text-gray-800 border-r border-gray-100">{step.action || <span className="text-gray-400 italic">—</span>}</div>
                            <div className="px-3 py-2.5 text-[12px] text-gray-700 border-r border-gray-100">{step.data || <span className="text-gray-400">N/A</span>}</div>
                            <div className="px-3 py-2.5 text-[12px] text-gray-700">{step.expectedResult || <span className="text-gray-400 italic">—</span>}</div>
                          </div>
                          {/* Expected result sub-row like Jira */}
                          {step.expectedResult && (
                            <div className="grid grid-cols-[32px_1fr] border-t border-gray-50 bg-gray-50/50">
                              <div className="border-r border-gray-100"></div>
                              <div className="px-3 py-1.5 text-[11px] text-gray-500">
                                <span className="font-medium text-gray-400 mr-2">Expected Result</span>
                                <span className="text-gray-600">{step.expectedResult}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      )) : stepLines.length > 0 ? stepLines.map((line: string, idx: number) => (
                        <div key={idx} className="grid grid-cols-[32px_1fr_1fr_1fr] border-b border-gray-100 hover:bg-gray-50 group">
                          <div className="px-2 py-2.5 text-[12px] text-gray-400 border-r border-gray-100 flex items-start justify-center">{idx + 1}</div>
                          <div className="px-3 py-2.5 text-[12px] text-gray-700 border-r border-gray-100">{line}</div>
                          <div className="px-3 py-2.5 text-[12px] text-gray-400 border-r border-gray-100 italic">—</div>
                          <div className="px-3 py-2.5 text-[12px] text-gray-400 italic">—</div>
                        </div>
                      )) : (
                        <div className="grid grid-cols-[32px_1fr_1fr_1fr]">
                          <div className="px-2 py-3 text-[12px] text-gray-400 border-r border-gray-100 text-center">—</div>
                          <div className="px-3 py-3 text-[12px] text-gray-400 italic border-r border-gray-100">No steps added yet</div>
                          <div className="px-3 py-3 border-r border-gray-100"></div>
                          <div className="px-3 py-3"></div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* ── Root Cause & Fix Description — always shown ── */}
          {true && (
            <div className="mt-6 space-y-4">
              {/* Root Cause — always shown */}
              {true && (
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <div className="bg-gray-50 px-4 py-2 border-b border-gray-200 flex items-center gap-2">
                    <span className="text-[12px] font-semibold text-gray-600 uppercase tracking-wide">
                      Root Cause
                      {(() => {
                        const _dl = ((issue as any)?.current_department || '').trim().toLowerCase();
                        return (_dl === 'dev' || _dl === 'migration') && !isMandatoryFieldsExemptDept()
                          ? <span className="text-red-500 ml-0.5 normal-case" title="Required to resolve this ticket">*</span>
                          : null;
                      })()}
                    </span>
                  </div>
                  <div className="px-4 py-3">
                    {editingCustomField === 'l2b_rootCause' ? (
                      <div className="flex flex-col gap-2">
                        <RichTextEditor
                          value={customFieldEditValue}
                          onChange={(html) => {
                            const words = html.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean);
                            if (words.length <= 500 || html.length < customFieldEditValue.length) setCustomFieldEditValue(html);
                          }}
                          placeholder="Describe the root cause… (paste or drag images)"
                          minHeight="120px"
                          members={allMembers}
                          onUploadingChange={setIsUploadingCustomField}
                        />
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-gray-400">{customFieldEditValue.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length} / 500 words</span>
                          <div className="flex gap-2">
                            <button disabled={isUploadingCustomField || savingCustomField} onClick={async () => { if (savingCustomField || isUploadingCustomField) return; if (HAS_PENDING_UPLOAD_PLACEHOLDER.test(customFieldEditValue)) { setCustomFieldSaveError('An image is still uploading — wait for it to finish before saving.'); return; } setCustomFieldSaveError(''); setSavingCustomField(true); try { await api.updateIssue(issueKey, { rootCause: customFieldEditValue }); await loadIssue(issueKey); setEditingCustomField(null); } catch(e) { console.error('Save rootCause failed', e); setCustomFieldSaveError('Not saved — check your connection and click Save again.'); } finally { setSavingCustomField(false); } }}
                              className="text-[12px] bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed">{isUploadingCustomField ? 'Uploading…' : savingCustomField ? 'Saving…' : 'Save'}</button>
                            <button onClick={() => setEditingCustomField(null)}
                              className="text-[12px] text-gray-500 px-3 py-1 rounded hover:bg-gray-100">Cancel</button>
                          </div>
                        </div>
                        {customFieldSaveError && <p className="text-[11px] text-red-600">{customFieldSaveError}</p>}
                      </div>
                    ) : (
                      <button onClick={() => { setEditingCustomField('l2b_rootCause'); setCustomFieldEditValue((issue as any).rootCause || ''); }}
                        className="w-full text-left text-[13px] text-gray-700 hover:bg-gray-50 rounded px-1 py-0.5 transition-colors min-h-[32px]">
                        {(issue as any).rootCause
                          ? (/<[a-z][\s\S]*>/i.test((issue as any).rootCause)
                              ? <div className="rich-html-content [&_img]:max-w-full [&_img]:rounded [&_img]:my-1 [&_a]:text-blue-600 [&_a]:underline break-words" dangerouslySetInnerHTML={{ __html: sanitizeForDisplay((issue as any).rootCause || '', TICKET_HTML) }} />
                              : <span className="whitespace-pre-wrap break-words">{(issue as any).rootCause}</span>)
                          : <span className="text-gray-400 italic">Click to add root cause…</span>}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Fix Description — always shown */}
              {true && (
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <div className="bg-gray-50 px-4 py-2 border-b border-gray-200 flex items-center gap-2">
                    <span className="text-[12px] font-semibold text-gray-600 uppercase tracking-wide">
                      Fix Description
                      {(() => {
                        const _dl = ((issue as any)?.current_department || '').trim().toLowerCase();
                        return (_dl === 'dev' || _dl === 'migration') && !isMandatoryFieldsExemptDept()
                          ? <span className="text-red-500 ml-0.5 normal-case" title="Required to resolve this ticket">*</span>
                          : null;
                      })()}
                    </span>
                  </div>
                  <div className="px-4 py-3">
                    {editingCustomField === 'l2b_fixDescription' ? (
                      <div className="flex flex-col gap-2">
                        <RichTextEditor
                          value={customFieldEditValue}
                          onChange={(html) => {
                            const words = html.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean);
                            if (words.length <= 500 || html.length < customFieldEditValue.length) setCustomFieldEditValue(html);
                          }}
                          placeholder="Describe the fix… (paste or drag images)"
                          minHeight="120px"
                          members={allMembers}
                          onUploadingChange={setIsUploadingCustomField}
                        />
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-gray-400">{customFieldEditValue.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length} / 500 words</span>
                          <div className="flex gap-2">
                            <button disabled={isUploadingCustomField || savingCustomField} onClick={async () => { if (savingCustomField || isUploadingCustomField) return; if (HAS_PENDING_UPLOAD_PLACEHOLDER.test(customFieldEditValue)) { setCustomFieldSaveError('An image is still uploading — wait for it to finish before saving.'); return; } setCustomFieldSaveError(''); setSavingCustomField(true); try { await api.updateIssue(issueKey, { fixDescription: customFieldEditValue }); await loadIssue(issueKey); setEditingCustomField(null); } catch(e) { console.error('Save fixDescription failed', e); setCustomFieldSaveError('Not saved — check your connection and click Save again.'); } finally { setSavingCustomField(false); } }}
                              className="text-[12px] bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed">{isUploadingCustomField ? 'Uploading…' : savingCustomField ? 'Saving…' : 'Save'}</button>
                            <button onClick={() => setEditingCustomField(null)}
                              className="text-[12px] text-gray-500 px-3 py-1 rounded hover:bg-gray-100">Cancel</button>
                          </div>
                        </div>
                        {customFieldSaveError && <p className="text-[11px] text-red-600">{customFieldSaveError}</p>}
                      </div>
                    ) : (
                      <button onClick={() => { setEditingCustomField('l2b_fixDescription'); setCustomFieldEditValue((issue as any).fixDescription || ''); }}
                        className="w-full text-left text-[13px] text-gray-700 hover:bg-gray-50 rounded px-1 py-0.5 transition-colors min-h-[32px]">
                        {(issue as any).fixDescription
                          ? (/<[a-z][\s\S]*>/i.test((issue as any).fixDescription)
                              ? <div className="rich-html-content [&_img]:max-w-full [&_img]:rounded [&_img]:my-1 [&_a]:text-blue-600 [&_a]:underline break-words" dangerouslySetInnerHTML={{ __html: sanitizeForDisplay((issue as any).fixDescription || '', TICKET_HTML) }} />
                              : <span className="whitespace-pre-wrap break-words">{(issue as any).fixDescription}</span>)
                          : <span className="text-gray-400 italic">Click to add fix description…</span>}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tabs: Comments / History -- Worklog's own tab was removed per
              explicit request (it duplicated the sidebar section below,
              which is the one place it now lives, matching real Jira's own
              single "Log work" placement). */}
          <div className="mt-6">
            <div className="flex items-center border-b border-gray-200">
              <button onClick={() => setActiveTab('comments')}
                className={`px-4 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors ${activeTab === 'comments' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                Comments ({(issue.comments || []).filter((c: any) => c.authorName !== 'System').length})
              </button>
<button onClick={() => setActiveTab('history')}
                className={`px-4 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors ${activeTab === 'history' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                History ({(issue.activity?.length || 0) + (issue.comments || []).filter((c: any) => c.authorName === 'System').length})
              </button>
            </div>

            {activeTab === 'comments' && (
              <div className="pt-5 space-y-4">
                {/* Comment input — back at the top, above the thread (moved to the
                    bottom earlier to match Jira's own layout, but reported back
                    that the top position was the correct one here). */}
                <div className="flex gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center text-gray-600 text-[11px] flex-shrink-0 mt-0.5 font-semibold">
                    {getInitials(user?.firstName, user?.lastName)}
                  </div>
                  <div className="flex-1 relative">
                    <RichTextEditor
                      value={commentText}
                      onChange={setCommentText}
                      placeholder="Add a comment… paste/drag images, attach files, type @ to mention"
                      minHeight="100px"
                      compact={true}
                      members={allMembers}
                      onUploadingChange={setIsUploadingComment}
                    />
                    <div className="flex items-center gap-3 mt-2">
                      <button onClick={handleAddComment} disabled={!commentText.trim() || submittingComment || isUploadingComment}
                        className="bg-blue-600 text-white text-[13px] font-medium px-4 py-1.5 rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5">
                        {submittingComment && <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin" />}
                        {submittingComment ? 'Saving…' : isUploadingComment ? 'Uploading…' : 'Save'}
                      </button>
                      <label className="flex items-center gap-1.5 text-[12px] text-gray-500 cursor-pointer select-none">
                        <input type="checkbox" checked={isInternal} onChange={e => setIsInternal(e.target.checked)} className="rounded border-gray-300" />
                        Internal note
                      </label>
                    </div>
                    {commentError && <p className="text-[12px] text-red-600 mt-1.5">{commentError}</p>}
                  </div>
                </div>

                {/* Existing comments — newest first, so the latest reply is visible
                    without scrolling past the whole thread. A "Reply" here only seeds
                    an @mention on a new top-level comment (no real threading, see
                    handleReplyToComment) rather than nesting under the original, so a
                    reply can appear above the comment it references in this order --
                    a minor cosmetic tradeoff accepted in exchange for the latest
                    activity always being at the top. */}
                {[...(issue.comments || [])].filter(c => c.authorName !== 'System' && c.author?.email !== 'system').reverse().map(comment => (
                  <div key={comment.id} className="flex gap-2.5 group/comment">
                    <div className="w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center text-gray-600 text-[11px] flex-shrink-0 font-semibold mt-0.5">
                      {getInitials(comment.author?.firstName ?? (comment.authorName ?? '').split(' ')[0], comment.author?.lastName ?? (comment.authorName ?? '').split(' ').slice(1).join(' '))}
                    </div>
                    <div className={`flex-1 ${comment.isInternal ? 'bg-yellow-50 border border-yellow-200 rounded p-3' : ''}`}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-[14px] font-semibold text-[#172B4D]">{comment.author?.firstName ? `${comment.author.firstName} ${comment.author.lastName ?? ''}`.trim() : (comment.authorName || 'Unknown')}</span>
                        <span className="text-[12px] text-[#6B778C]">{formatJiraDateTime(comment.createdAt)}</span>
                        {comment.isInternal && <span className="text-[10px] font-semibold bg-yellow-100 text-yellow-700 px-1.5 py-0.5 rounded">Internal</span>}
                        {comment.updatedAt && comment.updatedAt !== comment.createdAt && (
                          <span className="text-[10px] text-gray-400 italic">edited</span>
                        )}
                      </div>

                      {/* Edit mode */}
                      {editingCommentId === comment.id ? (
                        <div className="mt-1">
                          <RichTextEditor
                            value={editingCommentText}
                            onChange={setEditingCommentText}
                            minHeight="80px"
                            compact={true}
                            members={allMembers}
                            onUploadingChange={setIsUploadingEditComment}
                          />
                          {editCommentError && <p className="text-[11px] text-red-600 mt-1">{editCommentError}</p>}
                          <div className="flex gap-2 mt-1.5">
                            <button
                              onClick={() => handleSaveEditComment(comment.id)}
                              disabled={isUploadingEditComment || submittingEditComment}
                              className="text-[12px] bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700 font-medium disabled:opacity-40 disabled:cursor-not-allowed"
                            >{isUploadingEditComment ? 'Uploading…' : submittingEditComment ? 'Saving…' : 'Save'}</button>
                            <button
                              onClick={() => { setEditingCommentId(null); setEditCommentError(''); }}
                              className="text-[12px] text-gray-500 px-3 py-1 rounded hover:bg-gray-100"
                            >Cancel</button>
                          </div>
                        </div>
                      ) : deletingCommentId === comment.id ? (
                        /* Delete confirmation */
                        <div className="mt-1 bg-red-50 border border-red-200 rounded-md p-3">
                          <p className="text-[12px] text-red-700 mb-2">Are you sure you want to delete this comment? This cannot be undone.</p>
                          <div className="flex gap-2">
                            <button
                              disabled={deletingCommentBusy}
                              onClick={async () => {
                                if (deletingCommentBusy) return;
                                setDeletingCommentBusy(true);
                                setCommentDeleteError(null);
                                try {
                                  await api.deleteComment(comment.id);
                                  setDeletingCommentId(null);
                                  loadIssue(issueKey);
                                } catch (e: any) {
                                  setCommentDeleteError({ id: comment.id, msg: e?.message || 'Comment not deleted. Please try again.' });
                                } finally {
                                  setDeletingCommentBusy(false);
                                }
                              }}
                              className="text-[12px] bg-red-600 text-white px-3 py-1 rounded hover:bg-red-700 font-medium disabled:opacity-50"
                            >{deletingCommentBusy ? 'Deleting…' : 'Delete'}</button>
                            <button
                              disabled={deletingCommentBusy}
                              onClick={() => { setDeletingCommentId(null); setCommentDeleteError(null); }}
                              className="text-[12px] text-gray-500 px-3 py-1 rounded hover:bg-gray-100"
                            >Cancel</button>
                          </div>
                          {commentDeleteError?.id === comment.id && <p className="text-[11px] text-red-600 mt-1.5">{commentDeleteError.msg}</p>}
                        </div>
                      ) : (
                        <>
                          {renderCommentBody(comment.body)}
                          <CommentReactions
                            reactions={comment.reactions}
                            currentUserId={user?.id}
                            onToggle={(emoji) => handleToggleReaction(comment.id, emoji)}
                            className="mt-1"
                            members={allMembers}
                          />
                          {/* Reply · Edit · Delete actions — show on hover */}
                          <div className="flex gap-3 mt-1">
                            <button
                              onClick={() => handleReplyToComment(comment)}
                              className="text-[11px] text-gray-400 hover:text-blue-600 flex items-center gap-0.5 transition-colors"
                            >
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17L4 12M4 12L9 7M4 12H16C18.2091 12 20 13.7909 20 16V18" /></svg>
                              Reply
                            </button>
                            {/* Edit/Delete: your own comments, or admins (the server enforces the same). */}
                            {(comment.author?.id === user?.id || user?.role === 'admin') && (<>
                            <span className="text-gray-300 text-[11px]">·</span>
                            <button
                              onClick={() => { setEditingCommentId(comment.id); setEditingCommentText(comment.body); setEditCommentError(''); }}
                              className="text-[11px] text-gray-400 hover:text-blue-600 flex items-center gap-0.5 transition-colors"
                            >
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                              Edit
                            </button>
                            <span className="text-gray-300 text-[11px]">·</span>
                            <button
                              onClick={() => setDeletingCommentId(comment.id)}
                              className="text-[11px] text-gray-400 hover:text-red-600 flex items-center gap-0.5 transition-colors"
                            >
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                              Delete
                            </button>
                            </>)}
                          </div>
                          {/* Inline reply box -- directly under THIS comment, not the
                              main composer at the top. */}
                          {replyingToCommentId === comment.id && (
                            <div className="mt-2">
                              <RichTextEditor
                                value={replyText}
                                onChange={setReplyText}
                                minHeight="70px"
                                compact={true}
                                members={allMembers}
                                onUploadingChange={setIsUploadingReply}
                              />
                              <div className="flex gap-2 mt-1.5">
                                <button
                                  onClick={handleSubmitReply}
                                  disabled={!replyText.trim() || submittingReply || isUploadingReply}
                                  className="text-[12px] bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700 font-medium disabled:opacity-40 disabled:cursor-not-allowed"
                                >{isUploadingReply ? 'Uploading…' : submittingReply ? 'Saving…' : 'Save'}</button>
                                <button
                                  onClick={() => { setReplyingToCommentId(null); setReplyText(''); setReplyError(''); }}
                                  className="text-[12px] text-gray-500 px-3 py-1 rounded hover:bg-gray-100"
                                >Cancel</button>
                              </div>
                              {replyError && <p className="text-[11px] text-red-600 mt-1">{replyError}</p>}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
                {(!issue.comments || issue.comments.length === 0) && (
                  <p className="text-[13px] text-gray-400 py-6 text-center">No comments yet</p>
                )}
              </div>
            )}

            {activeTab === 'history' && (
              <div className="pt-4">
                {/* System auto-comments (department changes, round robin) */}
                {(issue.comments || []).filter((c: any) => c.authorName === 'System').length > 0 && (
                  <div className="space-y-0 mb-2">
                    {[...(issue.comments || [])].filter((c: any) => c.authorName === 'System').map((c: any) => (
                      <div key={c.id} className="flex items-start gap-3 py-3 border-b border-gray-100 last:border-0 px-1">
                        <div className="w-7 h-7 rounded-full bg-gray-200 flex items-center justify-center text-[10px] text-gray-500 flex-shrink-0 font-bold mt-0.5">S</div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1 mb-1">
                            <span className="font-semibold text-gray-700 text-[13px]">System</span>
                            <span className="text-gray-400 text-[11px]">{formatJiraDateTime(c.createdAt)}</span>
                          </div>
                          <div className="rich-html-content text-[12.5px] text-gray-600 break-words [&_img]:cursor-pointer" dangerouslySetInnerHTML={{ __html: sanitizeForDisplay(c.body || '', TICKET_HTML) }}
                            onClick={(e) => { const t = e.target as HTMLElement; if (t.tagName === 'IMG') { const src = (t as HTMLImageElement).src; if (src) setLightboxSrc(src); } }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {issue.activity && issue.activity.length > 0 ? (
                  <div className="space-y-0">
                    {/* Real Jira groups everything one action produced under a single
                        entry (one name/avatar/timestamp, several field lines below it)
                        -- a single "Routed to Dev" click here produced FOUR separate
                        entries (Status, Department, and two System SLA lines) all
                        sharing the same author-and-instant, read as four disconnected
                        events instead of the one action that actually happened.
                        Grouping consecutive entries that share both the same author
                        and the exact same timestamp (down to the millisecond, since
                        that's genuinely how they were written -- one backend request,
                        one NOW()) reconstructs that same single-action view without
                        changing anything about how history is stored. Entries from a
                        different author (e.g. an automated SYSTEM action interleaved
                        with a human one) never merge, even at an identical instant --
                        same rule Jira itself follows. */}
                    {(() => {
                      // Sanity tickets don't use dept_sla_log at all -- their real SLA
                      // is the separate Overall/QA/team clocks shown in the SLA panel
                      // above and in the breach badges right below. The "SLA
                      // started/resumed/paused/resolved — <dept>" lines below come from
                      // a different, unrelated department-handoff tracker that still
                      // runs on every ticket regardless of category; for a sanity ticket
                      // it's pure bookkeeping noise that happens to say "SLA" and a real
                      // department name, reading as if it were part of the actual SLA
                      // story (confirmed confusing on CF-35988: "SLA resolved —
                      // Migration" sitting right next to the correctly-labeled "Any
                      // queue"/"QA" breach badges). Drop just those for sanity tickets;
                      // real sanity SLA events (e.g. "SLA breach waived") are untouched.
                      const isSanityTicket = isSanityCategory((issue as any).ticketCategory);
                      const visibleActivity = isSanityTicket
                        ? issue.activity.filter((a: any) => !(a.field === 'sla' && /^SLA (started|resumed|paused|resolved) — /.test(a.newValue || '')))
                        : issue.activity;
                      const groups: { key: string; user: any; createdAt: string; items: typeof issue.activity }[] = [];
                      for (const a of visibleActivity) {
                        const last = groups[groups.length - 1];
                        const authorKey = a.user ? `${a.user.firstName || ''}_${a.user.lastName || ''}` : 'system';
                        if (last && last.key === authorKey && last.createdAt === a.createdAt) {
                          last.items.push(a);
                        } else {
                          groups.push({ key: authorKey, user: a.user, createdAt: a.createdAt, items: [a] });
                        }
                      }
                      return groups;
                    })().map((group, gi) => (
                      <div key={`${group.key}_${group.createdAt}_${gi}`} className="flex items-start gap-3 py-3 border-b border-gray-100 last:border-0 hover:bg-gray-50 px-1 rounded transition-colors">
                        {/* User avatar -- once per group, not once per field */}
                        <div className="w-7 h-7 rounded-full bg-blue-100 flex items-center justify-center text-[10px] text-blue-700 flex-shrink-0 font-bold mt-0.5">
                          {group.user ? (() => { const parts = (group.user.firstName||'').split(' '); return ((parts[0]?.[0]||'') + (parts[1]?.[0]||parts[0]?.[1]||'')).toUpperCase() || 'U'; })() : 'S'}
                        </div>
                        <div className="flex-1 min-w-0 space-y-2">
                          {group.items.map(a => (
                          <div key={a.id}>
                            {/* Who did what */}
                            <div className="flex items-center flex-wrap gap-1 text-[13px] mb-1">
                              <span className="font-semibold text-gray-800">{a.user?.firstName || 'System'}</span>
                              {a.field === 'comment' ? (
                                <span className="text-gray-500">
                                  {a.newValue === '[deleted]' ? 'deleted a comment' : a.oldValue ? 'edited a comment' : 'added a comment'}
                                </span>
                              ) : a.field === 'created' ? (
                                <span className="text-gray-500">created this ticket</span>
                              ) : a.field === 'sla' ? (
                                <span className="text-gray-500">SLA update</span>
                              ) : (
                                <>
                                  <span className="text-gray-500">changed</span>
                                  <span className="font-semibold text-gray-700">{historyFieldLabel(a.field)}</span>
                                </>
                              )}
                              <span className="text-gray-400 text-[11px] ml-1">{formatJiraDateTime(a.createdAt)}</span>
                              {/* Flags the specific status change that resolved this
                                  ticket past its SLA due time, right on its own History
                                  entry -- otherwise the only place that attribution
                                  shows at all is the separate SLA panel above, with no
                                  link back to which of possibly several status changes
                                  in this list actually caused it. Matched by exact
                                  timestamp since both this activity entry and the SLA
                                  panel's resolution history are built from the very
                                  same issue_history row. Now also surfaces how far past
                                  the due time this landed (resolvedAt - that SLA's own
                                  dueTime, the same reference point SlaPanel's own
                                  Late/On-time verdict already uses) and which
                                  department's SLA it was -- department-scoped SLA
                                  policies carry their own dept on `s.deptName`, so the
                                  breach is attributed to the policy that actually
                                  breached, not just whichever department currently
                                  holds the ticket. A single status change can resolve
                                  more than one SLA policy at once (e.g. a dept-scoped
                                  one and a space-wide one), so every match renders its
                                  own badge instead of collapsing to one. */}
                              {a.field === 'status' && Array.isArray(issue.sla) && issue.sla.flatMap((s: any) =>
                                (Array.isArray(s.history) ? s.history : [])
                                  .filter((h: any) => h.wasBreached && new Date(h.resolvedAt).getTime() === new Date(a.createdAt).getTime())
                                  .map((h: any) => ({ s, h }))
                              ).map(({ s, h }: any, i: number) => {
                                const overMs = new Date(h.resolvedAt).getTime() - new Date(s.dueTime).getTime();
                                const dept = s.sanity ? (s.sanityBadge || null) : (s.deptName || (issue as any).current_department || null);
                                const breachedByName = getBreachedByName(issue.activity, dept);
                                return (
                                  <span key={`${s.policyId}_${i}`} className="inline-flex items-center gap-1 text-[9.5px] font-bold text-red-600 bg-red-50 border border-red-200 rounded-full px-1.5 py-0.5">
                                    <AlertTriangle size={9} /> SLA Breached by {fmtSlaOverBy(overMs)}{dept ? ` — ${dept}` : ''}{breachedByName ? ` (${breachedByName})` : ''}
                                  </span>
                                );
                              })}
                            </div>
                            {/* Old → New value (skip for comments, created, and SLA events).
                                Root Cause/Fix Description/Description are rich-text fields --
                                their oldValue/newValue are HTML, not plain text, so showing
                                them verbatim here leaked raw markup like
                                '<span style="--tw-border-sp...">' straight onto the page. */}
                            {a.field !== 'comment' && a.field !== 'created' && a.field !== 'sla' && (() => {
                              const isRichTextField = a.field === 'rootCause' || a.field === 'fixDescription' || a.field === 'description';
                              const oldDisplay = isRichTextField && a.oldValue ? stripHtmlToText(a.oldValue).trim() : a.oldValue;
                              const newDisplay = isRichTextField && a.newValue ? stripHtmlToText(a.newValue).trim() : a.newValue;
                              return (
                              <div className="flex items-center gap-2 text-[12px]">
                                {oldDisplay ? (
                                  <span className="bg-red-50 text-red-600 px-2 py-0.5 rounded line-through max-w-[200px] truncate" title={oldDisplay}>{oldDisplay}</span>
                                ) : (
                                  <span className="text-gray-300 italic text-[11px]">None</span>
                                )}
                                <span className="text-gray-400">→</span>
                                {newDisplay ? (
                                  <span className="bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded font-medium max-w-[200px] truncate" title={newDisplay}>{newDisplay}</span>
                                ) : (
                                  <span className="text-gray-300 italic text-[11px]">None</span>
                                )}
                              </div>
                              );
                            })()}
                            {/* Full comment text -- skipped for a delete event, whose newValue
                                is the literal marker "[deleted]", not real comment text.
                                Used to be single-line-truncated to 120 chars, which cut
                                comments off mid-word ("half half showing") since the CSS
                                `truncate` class clips by pixel width before that character
                                limit is ever reached. Now shown in full, wrapped. */}
                            {a.field === 'comment' && a.newValue && a.newValue !== '[deleted]' && (() => {
                              const plain = stripHtmlToText(a.newValue).trim();
                              return (
                                <div className="text-[12px] text-gray-500 italic whitespace-pre-wrap break-words max-w-xl">"{plain}"</div>
                              );
                            })()}
                            {/* SLA lifecycle event (started/resumed/paused/resolved/breached) */}
                            {a.field === 'sla' && a.newValue && (
                              <div
                                title={/^SLA breached — [^(]*$/.test(a.newValue) ? 'No one was assigned at the time of breach' : undefined}
                                className={`inline-flex items-center gap-1 text-[11.5px] font-medium px-2 py-0.5 rounded-full ${
                                a.newValue.startsWith('SLA breached') ? 'bg-red-50 text-red-600'
                                : a.newValue.startsWith('SLA resolved') ? 'bg-emerald-50 text-emerald-600'
                                : a.newValue.startsWith('SLA paused') ? 'bg-amber-50 text-amber-600'
                                : 'bg-blue-50 text-blue-600'
                              }`}>
                                <Clock size={11} />
                                {a.newValue}
                              </div>
                            )}
                          </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-12 text-center">
                    <div className="text-gray-300 text-4xl mb-3">📋</div>
                    <p className="text-sm text-gray-400">No changes recorded yet</p>
                    <p className="text-xs text-gray-300 mt-1">Changes to this issue will appear here</p>
                  </div>
                )}
              </div>
            )}

          </div>
        </div>

        {/* ===== DRAG HANDLE ===== */}
        {/* Only meaningful once the two panels sit side by side again (lg
            and up) -- mouse-drag resizing between two vertically STACKED
            panels on mobile makes no sense (there's no horizontal boundary
            to drag), and touch has no mousedown event to begin with. */}
        <div
          className="hidden w-1 flex-shrink-0 cursor-col-resize hover:bg-blue-400 bg-gray-200 transition-colors relative group lg:block"
          onMouseDown={e => {
            isDragging.current = true;
            dragStartX.current = e.clientX;
            dragStartWidth.current = sidebarWidth;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            const onMove = (ev: MouseEvent) => {
              if (!isDragging.current) return;
              // The mouse button can be released outside the browser window
              // entirely (a fast drag past the edge, alt-tabbing mid-drag) --
              // some browsers never deliver that mouseup back to `document`
              // at all, so `onUp` below never runs and userSelect stays
              // 'none' on the WHOLE page forever after, silently breaking
              // text selection (and therefore copy) everywhere, including
              // Description and Comments, until the page is reloaded. Every
              // mousemove still reports the real button state via `buttons`
              // even when re-entering the window with the button no longer
              // held, so treat that as an implicit mouseup and self-heal.
              if (ev.buttons === 0) { onUp(); return; }
              const delta = dragStartX.current - ev.clientX;
              const newWidth = Math.min(500, Math.max(200, dragStartWidth.current + delta));
              setSidebarWidth(newWidth);
              latestSidebarWidthRef.current = newWidth;
            };
            const onUp = () => {
              isDragging.current = false;
              document.body.style.cursor = '';
              document.body.style.userSelect = '';
              document.removeEventListener('mousemove', onMove);
              document.removeEventListener('mouseup', onUp);
              window.removeEventListener('blur', onUp);
              try { localStorage.setItem('issueSidebarWidth', String(latestSidebarWidthRef.current)); } catch { /* non-critical */ }
            };
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
            // Second safety net: the window losing focus entirely mid-drag
            // (alt-tab, clicking into another app) means no more mouse events
            // reach this page at all, not even a self-healing mousemove.
            window.addEventListener('blur', onUp);
          }}
        >
          <div className="absolute inset-y-0 -left-1 -right-1" />
        </div>

        {/* ===== RIGHT SIDEBAR ===== */}
        {/* The user-resizable width (sidebarWidth) only makes sense once
            this sits beside the main content again (lg and up) -- set as a
            CSS variable rather than directly in `style` so the lg: prefix
            on w-[var(...)] can actually gate WHEN it applies; full-width
            (w-full) stacked below it on mobile, same as the main content
            column above it. */}
        <div
          style={{ ['--issue-sidebar-w' as string]: `${sidebarWidth}px` }}
          className="w-full flex-shrink-0 border-t border-[#DFE1E6] overflow-y-auto bg-[#FAFBFC] lg:w-[var(--issue-sidebar-w)] lg:border-t-0 lg:border-l"
        >

          {/* Status selector — Jira style */}
          <div className="px-4 pt-4 pb-3">
            <p className="text-[11px] font-semibold text-[#6B778C] uppercase tracking-widest mb-2">Status</p>
            {isHistoricalDeptViewForStatusDisplay && (
              <p className="text-[10.5px] text-amber-600 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 mb-2">
                Showing {viewDeptParam}'s own status — this ticket has since moved to {currentDeptForView || 'another queue'}.
              </p>
            )}
            <div className="relative">
              {/* Current status badge button — matches Jira's colored pill.
                  Read-only (not editable) while showing another queue's frozen
                  historical snapshot instead of the ticket's live status. */}
              <button
                onClick={() => canEdit && !isHistoricalDeptLockedForStatus && setShowStatusDropdown(v => !v)}
                disabled={!canEdit || isHistoricalDeptLockedForStatus}
                title={isHistoricalDeptLockedForStatus ? `Historical status as last seen in ${viewDeptParam}` : canEdit ? undefined : 'This ticket has moved to another queue — only that queue can change its status'}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-[12px] font-bold uppercase tracking-wide transition-all select-none ${canEdit && !isHistoricalDeptLockedForStatus ? 'hover:brightness-95' : 'cursor-not-allowed opacity-70'}`}
                style={{
                  backgroundColor: displayStat.color + '25',
                  color: displayStat.color,
                  border: `1.5px solid ${displayStat.color}60`,
                }}
              >
                {displayStat.name}
                {canEdit && !isHistoricalDeptLockedForStatus && <ChevronDown size={11} strokeWidth={2.5} />}
              </button>

              {showStatusDropdown && (() => {
                // Build list of valid transition targets from the current status
                const validTransitions = workflowTransitions.filter(
                  (t: any) => t.fromStatusId === issueStat.id
                );
                const validToIds = validTransitions.map((t: any) => t.toStatusId);

                // If the workflow has transitions from this status, show only those targets.
                // Otherwise fall back to showing all other statuses (unconstrained workflow).
                // The ticket's dept_statuses snapshot can carry an id from
                // either source depending on how it was last set: a real
                // statuses-table id (from a plain status change, synced by
                // the backend's "keep dept_statuses in sync" block) or a
                // queue-scoped qst_... id (from picking a custom queue
                // status directly) -- these don't necessarily match this
                // queue's OWN id for what's conceptually the same status
                // (e.g. dept_statuses held "status_qa_inprogress" while this
                // queue's own "In Progress" entry is "qst_migration_
                // inprogress"), so an id-only comparison silently failed to
                // recognize the ticket was already on that status and kept
                // offering it as a "move to" option. Also compare by name
                // (case-insensitive) as a fallback -- two statuses conceptually
                // named "In Progress" are the same status regardless of which
                // id happens to be attached to the snapshot right now.
                const issueStatNameLower = (issueStat.name || '').trim().toLowerCase();
                const isCurrentStatus = (s: any) => s.id === issueStat.id || (s.name || '').trim().toLowerCase() === issueStatNameLower;
                // A subtask can be independently routed via "Waiting for
                // X"/"Routed to X" here just like any regular ticket -- the
                // backend runs the same performDeptHandoff for it (restore-or-
                // round-robin assignee, SLA pause/resume). A subtask that
                // isn't manually routed still follows its parent automatically
                // whenever the PARENT moves (see cascadeDeptToChildren), so
                // this is only for the explicit manual override case.
                // Two different workflow transitions can each point at a
                // DIFFERENT status row (different id) that happens to share
                // the exact same display name (e.g. a queue-specific "In
                // Progress" alongside a generic one) -- validToIds mapped
                // each id to its own option with no regard for name
                // collisions, so the dropdown showed the same-looking "In
                // Progress" entry twice, indistinguishable to whoever's
                // picking from it. Deduplicated by name (case-insensitive,
                // first occurrence wins) since two options a user can't
                // tell apart are confusing regardless of having different
                // underlying ids.
                const dedupeByStatusName = (opts: { status: any; transitionName: string }[]) => {
                  const seen = new Set<string>();
                  return opts.filter((o) => {
                    const key = (o.status.name || '').trim().toLowerCase();
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                  });
                };
                const options: { status: any; transitionName: string }[] = dedupeByStatusName(
                  validToIds.length > 0
                    ? (validToIds
                        .map((toId: string) => {
                          const status = spaceStatuses.find((s: any) => s.id === toId);
                          const tr = validTransitions.find((t: any) => t.toStatusId === toId);
                          return status ? { status, transitionName: tr?.name || '' } : null;
                        })
                        .filter(Boolean) as { status: any; transitionName: string }[])
                        .filter(o => !isCurrentStatus(o.status))
                    : spaceStatuses
                        .filter((s: any) => !isCurrentStatus(s))
                        .map((s: any) => ({ status: s, transitionName: '' }))
                );

                return (
                  <Dropdown onClose={() => setShowStatusDropdown(false)} width="w-60" align="left-0">
                    {/* Header */}
                    <div className="px-3 py-2 border-b border-gray-100">
                      <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">
                        Move to status
                      </p>
                    </div>

                    {options.length === 0 ? (
                      <p className="px-3 py-3 text-[12px] text-gray-400 italic">
                        No transitions defined. {isSpaceAdmin && <Link href={resolveQueueWorkflowHref(issue.spaceKey, (issue as any).current_department)} className="text-blue-500 underline">Set up workflow</Link>}
                      </p>
                    ) : (
                      <div className="py-1">
                        {options.map(({ status: s, transitionName }) => (
                          <button
                            key={s.id}
                            onClick={() => handleStatusChange(s.id)}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 hover:bg-gray-50 transition-colors group"
                          >
                            <div className="flex-1 text-left">
                              {/* A named transition (e.g. Migration's "Resolved" ->
                                  "In Progress" labeled "Reopen") represents a
                                  user-facing ACTION, not the raw destination
                                  status -- show that as the primary label instead
                                  of the status name, with the real resulting
                                  status as a small hint underneath. Without this,
                                  the option always showed the destination status's
                                  own name ("In Progress") with the action name
                                  buried as a tiny "via Reopen" sub-label, when the
                                  whole point of naming a transition is for the
                                  action itself to be what the user picks. */}
                              <p className="text-[13px] font-semibold text-gray-800 leading-tight">
                                {transitionName || s.name}
                              </p>
                              {transitionName && transitionName.toLowerCase() !== s.name.toLowerCase() && (
                                <p className="text-[10px] text-gray-400 leading-tight mt-0.5">
                                  → {s.name}
                                </p>
                              )}
                            </div>
                            {/* Category chip */}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* View workflow link — admin/owner only */}
                    {isSpaceAdmin && (
                      <div className="border-t border-gray-100">
                        <Link
                          href={resolveQueueWorkflowHref(issue.spaceKey, (issue as any).current_department)}
                          onClick={() => setShowStatusDropdown(false)}
                          className="flex items-center gap-2 px-3 py-2 text-[11.5px] text-gray-400 hover:text-blue-600 hover:bg-gray-50 transition-colors"
                        >
                          <Settings size={11} /> View workflow
                        </Link>
                      </div>
                    )}
                  </Dropdown>
                );
              })()}
            </div>
          </div>

          <div className="h-px bg-gray-200 mx-4" />

          {/* Properties */}
          <div className={`px-4 py-3 space-y-0 ${!canEdit ? 'pointer-events-none opacity-70' : ''}`}>
            <p className="text-[11px] font-semibold text-[#6B778C] uppercase tracking-widest mb-3">Properties</p>
            {!canEdit && (
              <p className="text-[11px] text-amber-600 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 mb-2 -mt-1">
                This ticket has moved to another queue — you can view and comment, but only that queue can edit it.
              </p>
            )}

            {/* Pinned divider */}
            {pinnedFields.length > 0 && (
              <p className="text-[9.5px] font-semibold text-blue-400 uppercase tracking-widest mb-1 flex items-center gap-1"><Pin size={8} /> Pinned</p>
            )}

            {/* Pinned fields — rendered first */}
            {pinnedFields.includes('assignee') && (
              <PropRow label="Assignee" pinned onPin={() => togglePin('assignee')}>
                <div className="relative">
                  {isHistoricalDeptView && (
                    <p className="text-[10.5px] text-amber-600 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 mb-1.5">
                      Showing {viewDeptParam}&rsquo;s own assignee — this ticket has since moved to {currentDeptForView || 'another queue'}.
                    </p>
                  )}
                  <button onClick={() => !isHistoricalDeptLocked && setShowAssigneeDropdown(!showAssigneeDropdown)}
                    disabled={isHistoricalDeptLocked}
                    title={isHistoricalDeptLocked ? `Historical assignee as last seen in ${viewDeptParam}` : undefined}
                    className={`flex items-center gap-2 hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full ${isHistoricalDeptLocked ? 'cursor-not-allowed opacity-70' : ''}`}>
                    {displayAssignee ? (
                      <>
                        <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ backgroundColor: getAvatarColor(displayAssignee.id) }}>
                          {getInitials(displayAssignee.firstName, displayAssignee.lastName)}
                        </div>
                        <span className="text-[13px] text-gray-800 font-medium truncate">{displayAssignee.firstName} {displayAssignee.lastName}</span>
                      </>
                    ) : (
                      <>
                        <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center flex-shrink-0">
                          <User size={11} className="text-gray-400" />
                        </div>
                        <span className="text-[13px] text-gray-400">Unassigned</span>
                      </>
                    )}
                    <ChevronDown size={10} className="text-gray-300 ml-auto flex-shrink-0" />
                  </button>
                  {showAssigneeDropdown && (
                    <Dropdown onClose={() => { setShowAssigneeDropdown(false); setAssigneeSearch(''); }} width="w-72" align="left-0">
                      <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-b border-gray-100">Assign to</div>
                      <div className="px-2 py-2 border-b border-gray-100">
                        <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-2 py-1.5">
                          <Search size={12} className="text-gray-400 flex-shrink-0" />
                          <input autoFocus value={assigneeSearch} onChange={(e) => setAssigneeSearch(e.target.value)}
                            placeholder="Search assignee…"
                            className="flex-1 bg-transparent text-[12px] text-gray-700 outline-none placeholder:text-gray-400" />
                          {assigneeSearch && <button onClick={() => setAssigneeSearch('')}><X size={11} className="text-gray-400" /></button>}
                        </div>
                      </div>
                      <div className="max-h-52 overflow-y-auto py-1">
                        {!assigneeSearch && (
                          <>
                            <button onClick={() => { handleAssigneeChange(null); setAssigneeSearch(''); }}
                              className="w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 text-gray-500">
                              <div className="w-5 h-5 rounded-full bg-gray-100 flex items-center justify-center"><User size={10} className="text-gray-400" /></div>
                              Unassigned {!issue.assignee && <Check size={11} className="ml-auto text-blue-600" />}
                            </button>
                            {user && (
                              <button onClick={() => { handleAssigneeChange(user.id); setAssigneeSearch(''); }}
                                className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-blue-50 ${issue.assignee?.id === user.id ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-700'}`}>
                                <div className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[8px] font-bold flex-shrink-0" style={{ backgroundColor: getAvatarColor(user.id) }}>{getInitials((user as any).firstName, (user as any).lastName)}</div>
                                <span className="flex-1 text-left truncate">
                                  {(user as any).firstName} {(user as any).lastName}
                                  <span className="ml-1 text-[11px] text-blue-500 font-normal">(Assign to me)</span>
                                </span>
                                {issue.assignee?.id === user.id && <Check size={11} className="ml-auto text-blue-600 flex-shrink-0" />}
                              </button>
                            )}
                          </>
                        )}
                        {spaceMembers
                          .filter(m => {
                            const mb = (m as any).user || m;
                            const name = `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase();
                            return name.includes(assigneeSearch.toLowerCase());
                          })
                          .map(m => {
                            const mb = (m as any).user || m;
                            const isSel = issue.assignee?.id === mb.id;
                            return (
                              <button key={mb.id} onClick={() => { handleAssigneeChange(mb.id); setAssigneeSearch(''); }}
                                className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 ${isSel ? 'text-blue-600 font-medium' : 'text-gray-700'}`}>
                                <div className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[8px] font-bold" style={{ backgroundColor: getAvatarColor(mb.id) }}>{getInitials(mb.firstName, mb.lastName)}</div>
                                <span className="flex-1 text-left truncate">{mb.firstName} {mb.lastName}</span>
                                {isSel && <Check size={11} className="ml-auto text-blue-600" />}
                              </button>
                            );
                          })}
                        {assigneeSearch && spaceMembers.filter(m => { const mb = (m as any).user || m; return `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase().includes(assigneeSearch.toLowerCase()); }).length === 0 && (
                          <p className="px-3 py-3 text-[12px] text-gray-400 text-center">No members found</p>
                        )}
                      </div>
                    </Dropdown>
                  )}
                </div>
              </PropRow>
            )}
            {pinnedFields.includes('reporter') && (
              <PropRow label="Reporter" pinned onPin={() => togglePin('reporter')}>
                <div className="relative">
                  <button onClick={() => setShowReporterDropdown(!showReporterDropdown)}
                    className="flex items-center gap-2 hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full">
                    {issue.reporter ? (
                      <>
                        <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ backgroundColor: getAvatarColor(issue.reporter.id) }}>
                          {getInitials(issue.reporter.firstName, issue.reporter.lastName)}
                        </div>
                        <span className="text-[13px] text-gray-800 font-medium truncate">{issue.reporter.firstName} {issue.reporter.lastName}</span>
                      </>
                    ) : (
                      <>
                        <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center flex-shrink-0">
                          <User size={11} className="text-gray-400" />
                        </div>
                        <span className="text-[13px] text-gray-400">None</span>
                      </>
                    )}
                    <ChevronDown size={10} className="text-gray-300 ml-auto flex-shrink-0" />
                  </button>
                  {showReporterDropdown && (
                    <Dropdown onClose={() => { setShowReporterDropdown(false); setReporterSearch(''); }} width="w-72" align="left-0">
                      <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-b border-gray-100">Reported by</div>
                      <div className="px-2 py-2 border-b border-gray-100">
                        <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-2 py-1.5">
                          <Search size={12} className="text-gray-400 flex-shrink-0" />
                          <input autoFocus value={reporterSearch} onChange={(e) => setReporterSearch(e.target.value)}
                            placeholder="Search reporter…"
                            className="flex-1 bg-transparent text-[12px] text-gray-700 outline-none placeholder:text-gray-400" />
                          {reporterSearch && <button onClick={() => setReporterSearch('')}><X size={11} className="text-gray-400" /></button>}
                        </div>
                      </div>
                      <div className="max-h-52 overflow-y-auto py-1">
                        {!reporterSearch && (
                          <button onClick={() => { handleReporterChange(null); setReporterSearch(''); }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 text-gray-500">
                            <div className="w-5 h-5 rounded-full bg-gray-100 flex items-center justify-center"><User size={10} className="text-gray-400" /></div>
                            None {!issue.reporter && <Check size={11} className="ml-auto text-blue-600" />}
                          </button>
                        )}
                        {spaceMembers
                          .filter(m => {
                            const mb = (m as any).user || m;
                            const name = `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase();
                            return name.includes(reporterSearch.toLowerCase());
                          })
                          .map(m => {
                            const mb = (m as any).user || m;
                            const isSel = issue.reporter?.id === mb.id;
                            return (
                              <button key={mb.id} onClick={() => { handleReporterChange(mb.id); setReporterSearch(''); }}
                                className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 ${isSel ? 'text-blue-600 font-medium' : 'text-gray-700'}`}>
                                <div className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[8px] font-bold" style={{ backgroundColor: getAvatarColor(mb.id) }}>{getInitials(mb.firstName, mb.lastName)}</div>
                                <span className="flex-1 text-left truncate">{mb.firstName} {mb.lastName}</span>
                                {isSel && <Check size={11} className="ml-auto text-blue-600" />}
                              </button>
                            );
                          })}
                        {reporterSearch && spaceMembers.filter(m => { const mb = (m as any).user || m; return `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase().includes(reporterSearch.toLowerCase()); }).length === 0 && (
                          <p className="px-3 py-3 text-[12px] text-gray-400 text-center">No members found</p>
                        )}
                      </div>
                    </Dropdown>
                  )}
                </div>
              </PropRow>
            )}
            {pinnedFields.includes('priority') && (
              <PropRow label="Priority" pinned onPin={() => togglePin('priority')}>
                <div className="px-1.5 py-1">
                  <PriorityDropdown value={issue.priority} onChange={handlePriorityChange} />
                </div>
              </PropRow>
            )}
            {pinnedFields.includes('dueDate') && (
              <PropRow label="Due Date" pinned onPin={() => togglePin('dueDate')}>
                {editing === 'dueDate' ? (
                  <div className="flex items-center gap-1.5 px-1.5 py-1" onClick={e => e.stopPropagation()}>
                    <input type="date" value={editValue} onChange={e => setEditValue(e.target.value)}
                      className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none" autoFocus
                      onKeyDown={e => { if (e.key === 'Enter') handleUpdate('dueDate', editValue || null); if (e.key === 'Escape') setEditing(null); }} />
                    <button onClick={() => handleUpdate('dueDate', editValue || null)} className="text-blue-600"><Check size={13} /></button>
                    <button onClick={() => setEditing(null)} className="text-gray-400"><X size={13} /></button>
                  </div>
                ) : (
                  <button onClick={() => { setEditing('dueDate'); setEditValue(issue.dueDate ? issue.dueDate.split('T')[0] : ''); }}
                    className="text-[13px] text-gray-700 hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full text-left">
                    {issue.dueDate ? formatDate(issue.dueDate) : <span className="text-gray-400">None</span>}
                  </button>
                )}
              </PropRow>
            )}
            {customFields.filter(cf => pinnedFields.includes(`cf_${cf.id}`) && cf.fieldType !== 'department-routing' && cf.type !== 'department-routing').map(cf => {
              const KNOWN_CF_OPTIONS: Record<string, string[]> = {
                'Product Type':    ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'],
                'Work Type':       ['New','Ongoing','Renewal','Upsell','Downgrade','Others'],
                'Project Manager': projectManagerOptions,
                'Combination':     ['Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Box - Microsoft','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','MyDrive to MyDrive','My Drive - My Drive','MyDrive - MyDrive','Shared Drive- Shared Drive','Shared Drive- SharePoint','Shared Drive - Onedrive','Shared Drive - Egnyte','Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive','OneDrive - Amazon S3','Box - Amazon S3','SharePoint - Azure','Shared Drive - Azure','Amazon S3 - SharePoint','SharePoint - Shared Drive','SharePoint - Mydrive','SharePoint - SharePoint','Onedrive - Onedrive','Onedrive - MyDrive','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Teams to Slack','Chat To Slack','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail','Drive Change','Other'],
              };
              const effectiveType = cf.fieldType || cf.type || '';
              const fieldOptions: string[] = (cf.options?.length ? cf.options : KNOWN_CF_OPTIONS[cf.name]) || [];
              const isSelectType = (ft: string) => ft === 'select-single' || ft === 'radio' || ft === 'Select List (single choice)' || ft === 'Select List (multiple choices)' || ft === 'select-multi' || ft === 'Checkboxes' || ft === 'Radio Buttons';
              const isUserType = (ft: string) => ft === 'User' || ft === 'user';
              const isSelect = isSelectType(effectiveType);
              // Same value lookup as the unpinned custom-field list below.
              // These were missing here, so pinning any non-SLA custom field
              // threw "currentVal is not defined" and crashed the ticket page.
              const nativeKey = NATIVE_FIELD_MAP[cf.name];
              const nativeVal = nativeKey ? ((issue as any)[nativeKey] || '') : '';
              const currentVal = customFieldValues[cf.id] || nativeVal || '';
              return (
              <PropRow key={`pinned_cf_${cf.id}`} label={cf.name} pinned onPin={() => togglePin(`cf_${cf.id}`)}>
                {editingCustomField === cf.id ? (
                  <div className="flex flex-wrap items-center gap-1.5 px-1.5 py-1" onClick={e => e.stopPropagation()}>
                    {effectiveType === 'date' ? (
                      <input type="date" value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)}
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none" autoFocus />
                    ) : isUserType(effectiveType) && fieldOptions.length > 0 ? (
                      <select value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none bg-white">
                        <option value="">None</option>
                        {fieldOptions.map((name: string) => <option key={name} value={name}>{name}</option>)}
                      </select>
                    ) : effectiveType === 'department-routing' && fieldOptions.length > 0 ? (
                      <select value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none bg-white">
                        <option value="">None</option>
                        {fieldOptions.map((opt: string) => {
                          const deptName = String(opt).split('|')[0].trim();
                          return <option key={opt} value={deptName}>{deptName}</option>;
                        })}
                      </select>
                    ) : isSelect && fieldOptions.length > 0 ? (
                      <select value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none bg-white">
                        <option value="">None</option>
                        {fieldOptions.map((opt: string) => <option key={opt} value={opt}>{opt}</option>)}
                      </select>
                    ) : (
                      <input type={cf.fieldType === 'number' ? 'number' : 'text'} value={customFieldEditValue}
                        onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none w-28"
                        onKeyDown={e => { if (e.key === 'Escape') setEditingCustomField(null); }} />
                    )}
                    <button onClick={() => saveCustomFieldValue(cf.id, nativeKey, customFieldEditValue)} disabled={savingCustomField}
                      title="Save" aria-label={`Save ${cf.name}`} className="text-blue-600 disabled:opacity-40"><Check size={13} /></button>
                    <button onClick={() => setEditingCustomField(null)} title="Cancel" aria-label="Cancel" className="text-gray-400"><X size={13} /></button>
                    {customFieldSaveError && <span className="basis-full text-[11px] text-red-600">{customFieldSaveError}</span>}
                  </div>
                ) : (
                  (() => {
                    const slaVal = getSLAFieldDisplayValue(cf);
                    const displayVal = slaVal ? slaVal.value : (currentVal || null);
                    return (
                      <button onClick={() => { setEditingCustomField(cf.id); setCustomFieldEditValue(currentVal); }}
                        className="text-[13px] hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full text-left">
                        {displayVal ? (
                          <span className={
                            slaVal
                              ? (slaVal.isBreached ? 'font-semibold text-red-600' : 'font-medium text-green-600')
                              : 'text-gray-700'
                          }>{displayVal}</span>
                        ) : <span className="text-gray-400">None</span>}
                      </button>
                    );
                  })()
                )}
              </PropRow>
              );
            })}

            {/* Divider between pinned and rest */}
            {pinnedFields.length > 0 && (
              <div className="h-px bg-blue-100 my-1" />
            )}

            {/* Assignee */}
            {!pinnedFields.includes('assignee') && <PropRow label="Assignee" onPin={() => togglePin('assignee')}>
              <div className="relative">
                {isHistoricalDeptView && (
                  <p className="text-[10.5px] text-amber-600 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 mb-1.5">
                    Showing {viewDeptParam}&rsquo;s own assignee — this ticket has since moved to {currentDeptForView || 'another queue'}.
                  </p>
                )}
                <button onClick={() => !isHistoricalDeptLocked && setShowAssigneeDropdown(!showAssigneeDropdown)}
                  disabled={isHistoricalDeptLocked}
                  title={isHistoricalDeptLocked ? `Historical assignee as last seen in ${viewDeptParam}` : undefined}
                  className={`flex items-center gap-2 hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full ${isHistoricalDeptLocked ? 'cursor-not-allowed opacity-70' : ''}`}>
                  {displayAssignee ? (
                    <>
                      <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ backgroundColor: getAvatarColor(displayAssignee.id) }}>
                        {getInitials(displayAssignee.firstName, displayAssignee.lastName)}
                      </div>
                      <span className="text-[13px] text-gray-800 font-medium truncate">{displayAssignee.firstName} {displayAssignee.lastName}</span>
                    </>
                  ) : (
                    <>
                      <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center flex-shrink-0">
                        <User size={11} className="text-gray-400" />
                      </div>
                      <span className="text-[13px] text-gray-400">Unassigned</span>
                    </>
                  )}
                  <ChevronDown size={10} className="text-gray-300 ml-auto flex-shrink-0" />
                </button>
                {showAssigneeDropdown && (
                  <Dropdown onClose={() => { setShowAssigneeDropdown(false); setAssigneeSearch(''); }} width="w-72" align="left-0">
                    <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-b border-gray-100">Assign to</div>
                    <div className="px-2 py-2 border-b border-gray-100">
                      <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-2 py-1.5">
                        <Search size={12} className="text-gray-400 flex-shrink-0" />
                        <input autoFocus value={assigneeSearch} onChange={(e) => setAssigneeSearch(e.target.value)}
                          placeholder="Search assignee…"
                          className="flex-1 bg-transparent text-[12px] text-gray-700 outline-none placeholder:text-gray-400" />
                        {assigneeSearch && <button onClick={() => setAssigneeSearch('')}><X size={11} className="text-gray-400" /></button>}
                      </div>
                    </div>
                    <div className="max-h-52 overflow-y-auto py-1">
                      {!assigneeSearch && (
                        <>
                          <button onClick={() => { handleAssigneeChange(null); setAssigneeSearch(''); }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 text-gray-500">
                            <div className="w-5 h-5 rounded-full bg-gray-100 flex items-center justify-center"><User size={10} className="text-gray-400" /></div>
                            Unassigned {!issue.assignee && <Check size={11} className="ml-auto text-blue-600" />}
                          </button>
                          {user && (
                            <button onClick={() => { handleAssigneeChange(user.id); setAssigneeSearch(''); }}
                              className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-blue-50 ${issue.assignee?.id === user.id ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-700'}`}>
                              <div className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[8px] font-bold flex-shrink-0" style={{ backgroundColor: getAvatarColor(user.id) }}>{getInitials(user.firstName, user.lastName)}</div>
                              <span className="flex-1 text-left truncate">
                                {user.firstName} {user.lastName}
                                <span className="ml-1 text-[11px] text-blue-500 font-normal">(Assign to me)</span>
                              </span>
                              {issue.assignee?.id === user.id && <Check size={11} className="ml-auto text-blue-600 flex-shrink-0" />}
                            </button>
                          )}
                        </>
                      )}
                      {spaceMembers
                        .filter(m => {
                          const mb = (m as any).user || m;
                          const name = `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase();
                          return name.includes(assigneeSearch.toLowerCase());
                        })
                        .map(m => {
                          const mb = (m as any).user || m;
                          const isSel = issue.assignee?.id === mb.id;
                          return (
                            <button key={mb.id} onClick={() => { handleAssigneeChange(mb.id); setAssigneeSearch(''); }}
                              className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 ${isSel ? 'text-blue-600 font-medium' : 'text-gray-700'}`}>
                              <div className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[8px] font-bold" style={{ backgroundColor: getAvatarColor(mb.id) }}>{getInitials(mb.firstName, mb.lastName)}</div>
                              <span className="flex-1 text-left truncate">{mb.firstName} {mb.lastName}</span>
                              {isSel && <Check size={11} className="ml-auto text-blue-600" />}
                            </button>
                          );
                        })}
                      {assigneeSearch && spaceMembers.filter(m => { const mb = (m as any).user || m; return `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase().includes(assigneeSearch.toLowerCase()); }).length === 0 && (
                        <p className="px-3 py-3 text-[12px] text-gray-400 text-center">No members found</p>
                      )}
                    </div>
                  </Dropdown>
                )}
              </div>
            </PropRow>}

            {/* Reporter */}
            {!pinnedFields.includes('reporter') && <PropRow label="Reporter" onPin={() => togglePin('reporter')}>
              <div className="relative">
                <button onClick={() => setShowReporterDropdown(!showReporterDropdown)}
                  className="flex items-center gap-2 hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full">
                  {issue.reporter ? (
                    <>
                      <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ backgroundColor: getAvatarColor(issue.reporter.id) }}>
                        {getInitials(issue.reporter.firstName, issue.reporter.lastName)}
                      </div>
                      <span className="text-[13px] text-gray-800 font-medium truncate">{issue.reporter.firstName} {issue.reporter.lastName}</span>
                    </>
                  ) : (
                    <>
                      <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center flex-shrink-0">
                        <User size={11} className="text-gray-400" />
                      </div>
                      <span className="text-[13px] text-gray-400">None</span>
                    </>
                  )}
                  <ChevronDown size={10} className="text-gray-300 ml-auto flex-shrink-0" />
                </button>
                {showReporterDropdown && (
                  <Dropdown onClose={() => { setShowReporterDropdown(false); setReporterSearch(''); }} width="w-72" align="left-0">
                    <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-b border-gray-100">Reported by</div>
                    <div className="px-2 py-2 border-b border-gray-100">
                      <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-2 py-1.5">
                        <Search size={12} className="text-gray-400 flex-shrink-0" />
                        <input autoFocus value={reporterSearch} onChange={(e) => setReporterSearch(e.target.value)}
                          placeholder="Search reporter…"
                          className="flex-1 bg-transparent text-[12px] text-gray-700 outline-none placeholder:text-gray-400" />
                        {reporterSearch && <button onClick={() => setReporterSearch('')}><X size={11} className="text-gray-400" /></button>}
                      </div>
                    </div>
                    <div className="max-h-52 overflow-y-auto py-1">
                      {!reporterSearch && (
                        <button onClick={() => { handleReporterChange(null); setReporterSearch(''); }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 text-gray-500">
                          <div className="w-5 h-5 rounded-full bg-gray-100 flex items-center justify-center"><User size={10} className="text-gray-400" /></div>
                          None {!issue.reporter && <Check size={11} className="ml-auto text-blue-600" />}
                        </button>
                      )}
                      {spaceMembers
                        .filter(m => {
                          const mb = (m as any).user || m;
                          const name = `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase();
                          return name.includes(reporterSearch.toLowerCase());
                        })
                        .map(m => {
                          const mb = (m as any).user || m;
                          const isSel = issue.reporter?.id === mb.id;
                          return (
                            <button key={mb.id} onClick={() => { handleReporterChange(mb.id); setReporterSearch(''); }}
                              className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] hover:bg-gray-50 ${isSel ? 'text-blue-600 font-medium' : 'text-gray-700'}`}>
                              <div className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[8px] font-bold" style={{ backgroundColor: getAvatarColor(mb.id) }}>{getInitials(mb.firstName, mb.lastName)}</div>
                              <span className="flex-1 text-left truncate">{mb.firstName} {mb.lastName}</span>
                              {isSel && <Check size={11} className="ml-auto text-blue-600" />}
                            </button>
                          );
                        })}
                      {reporterSearch && spaceMembers.filter(m => { const mb = (m as any).user || m; return `${mb.firstName || ''} ${mb.lastName || ''}`.toLowerCase().includes(reporterSearch.toLowerCase()); }).length === 0 && (
                        <p className="px-3 py-3 text-[12px] text-gray-400 text-center">No members found</p>
                      )}
                    </div>
                  </Dropdown>
                )}
              </div>
            </PropRow>}

            {/* Department — only shown when the field is assigned to this space.
                canEdit is deliberately NOT the general `canEdit` permission flag
                above (that one governs whether this person can edit the ticket
                AT ALL, and is true for anyone) -- once a ticket already has a
                department, it should only ever change as a side effect of a
                "Routed to X" status transition, never picked directly from a
                plain dropdown. But a ticket created with NO department at all
                (current_department is null/empty) has no queue context to pull
                a "Routed to X" option from in the first place, so locking it
                unconditionally leaves it permanently stuck with no department
                and no way to ever get one -- allow the one-time direct pick
                only while it's still empty. */}
            <DepartmentField
              issueKey={issueKey}
              canEdit={!(issue as any).current_department}
              currentDepartment={(issue as any).current_department || null}
              spaceKey={issue.spaceKey || issueKey.split('-').slice(0, -1).join('-')}
              spaceId={issue.spaceId}
              currentBoardKey={issue.spaceKey || issueKey.split('-').slice(0, -1).join('-')}
              onChanged={() => loadIssue(issueKey)}
              onDeptChangeBlocked={() => setDeptBlockModal(true)}
              onRequestDeptChange={(dept, execute) => {
                const missing = getMissingCoreFields();
                if (missing.length > 0) {
                  setMandatoryModal({ missingFields: missing, context: 'department' });
                  return;
                }
                setPendingDeptChange({ dept, execute });
              }}
            />

            {/* Ticket Type — same underlying `type` field as the icon dropdown next
                to the ticket key up top, just also surfaced here as its own
                Properties row (that icon-only dropdown wasn't discoverable as
                "the place to set the ticket's type" the way every other field
                here is, each with its own labeled row). */}
            <PropRow label="Ticket Type">
              <div className="px-1.5 py-1">
                <TicketTypeDropdown value={issue.type} options={issueTypes} onChange={handleTypeChange} />
              </div>
            </PropRow>

            {/* Priority */}
            {!pinnedFields.includes('priority') && <PropRow label="Priority" onPin={() => togglePin('priority')}>
              <div className="px-1.5 py-1">
                <PriorityDropdown value={issue.priority} onChange={handlePriorityChange} />
              </div>
            </PropRow>}



            {/* Due Date */}
            {!pinnedFields.includes('dueDate') && <PropRow label="Due Date" onPin={() => togglePin('dueDate')}>
              {editing === 'dueDate' ? (
                <div className="flex items-center gap-1.5 px-1.5 py-1" onClick={e => e.stopPropagation()}>
                  <input type="date" value={editValue} onChange={e => setEditValue(e.target.value)}
                    className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none" autoFocus
                    onKeyDown={e => { if (e.key === 'Enter') handleUpdate('dueDate', editValue || null); if (e.key === 'Escape') setEditing(null); }} />
                  <button onClick={() => handleUpdate('dueDate', editValue || null)} className="text-blue-600"><Check size={13} /></button>
                  <button onClick={() => setEditing(null)} className="text-gray-400"><X size={13} /></button>
                </div>
              ) : (
                <button onClick={() => { setEditing('dueDate'); setEditValue(issue.dueDate ? issue.dueDate.split('T')[0] : ''); }}
                  className="text-[13px] text-gray-700 hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full text-left">
                  {issue.dueDate ? formatDate(issue.dueDate) : <span className="text-gray-400">None</span>}
                </button>
              )}
            </PropRow>}


            {/* Parent */}
            {issue.parent && (
              <PropRow label="Parent">
                <Link href={`/issues/${issue.parent.cfKey ?? issue.parent.key}`} className="text-[13px] text-blue-600 hover:underline px-1.5 py-1">{issue.parent.cfKey ?? issue.parent.key}</Link>
              </PropRow>
            )}

            {/* Ticket Category -- every board; "Daily Task" is Infra-only, by
                request -- same "department is Infra" check CreateIssueModal
                uses for its own Infra-only fields. */}
            {renderCustomField('ticketCategory', 'Ticket Category', 'select',
              String((issue as any).current_department || '').trim().toLowerCase() === 'infra'
                ? [...TICKET_CATEGORIES, 'Daily Task']
                : TICKET_CATEGORIES,
              'all')}

            {/* Sanity Bug Type -- only on a subtask of a Sanity ticket. A
                Blocker pauses the parent's Sanity QA clock while open. */}
            {issue.parent && (isSanityCategory((issue as any).ticketCategory) || (issue as any).sanityBugType) && (
              <PropRow label="Sanity Bug Type">
                <select
                  value={(issue as any).sanityBugType || ''}
                  onChange={e => handleUpdate('sanityBugType', e.target.value || null)}
                  className="text-[13px] text-gray-700 bg-transparent hover:bg-white rounded-md px-1 py-1 -ml-1 outline-none w-full"
                >
                  <option value="">None</option>
                  <option value="blocker">Sanity Blocker</option>
                  <option value="non_blocker">Sanity Non-Blocker</option>
                </select>
              </PropRow>
            )}

            {/* ── L2B Custom Fields ─────────────────────────────────────── */}
            {issue.spaceKey === 'L2BOARD' && (() => {
              // Root Cause & Fix Description moved to main body (below Linked Work Items)
              const l2bFields: { key: string; label: string; type: 'select' | 'multiselect' | 'textarea'; options?: string[] }[] = [
                { key: 'productType',    label: 'Product Type',    type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'productionTicket', label: 'Production Ticket', type: 'select',  options: ['Operational Support','Code Fixes','Permanent Fix'] },
                { key: 'projectPool',    label: 'Project Pool',    type: 'select',      options: ['ENT', 'SMB'] },
                { key: 'combination',    label: 'Combination',     type: 'multiselect', options: ['Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','My Drive - My Drive','MyDrive - MyDrive','Shared Drive- Shared Drive','Shared Drive- SharePoint ','Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','Box - Citrix','DropBox - Azure','Dropbox - Box','DropBox - Egnyte','Citrix - Citrix','Shared Drive - Egnyte','Shared Drive - Onedrive','SharePoint -  Shared Drive','SharePoint - Mydrive','SharePoint - SharePoint ','SharePoint - Egnyte','NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive','OneDrive - Amazon S3','Box - Amazon S3','Share Point - Amazon S3','Shared Drive - Amazon S3','Sharefile - Amazon S3','SharePoint - Azure','Shared Drive - Azure','Sharefile - Azure','Egnyte - Azure','Egnyte - Dropbox','Amazon S3 - SharePoint','Onedrive - Onedrive','Onedrive - MyDrive','Amazon workdocs - NFS','Slack to Slack','Chat to Chat','Teams to Teams','Meta to Chat','Meta to Viva','Meta to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail','Other','Amazon workdocs - Onedrive/SharePoint','MyDrive to MyDrive','ShareFile to SharePoint','ShareFile to ShareDrive','Drive Change','Box - Microsoft','Chat to Team','Teams to Slack','Chat To Slack'] },
                { key: 'projectManager', label: 'Project Manager',  type: 'multiselect', options: projectManagerOptions },
                { key: 'customerName',  label: 'Customer Name',   type: 'multiselect', options: ['Accenture','Adobe','Airbnb','Amazon','American Airlines','Apple','AT&T','Bank of America','Best Buy','Boeing','Capital One','Cisco','Citigroup','Coca-Cola','Comcast','CVS Health','Dell','Delta Air Lines','Deloitte','Disney','eBay','ExxonMobil','Facebook','FedEx','Ford','General Electric','General Motors','Goldman Sachs','Google','HP','IBM','Intel','J.P. Morgan','Johnson & Johnson','JPMorgan Chase','KPMG','Lockheed Martin','McDonald\'s','McKinsey','Merck','MetLife','Microsoft','Morgan Stanley','Netflix','Nike','Oracle','PepsiCo','Pfizer','Procter & Gamble','Raytheon','Salesforce','Samsung','SAP','Siemens','Sony','Sprint','Target','Tesla','Texas Instruments','The Home Depot','Twitter','UnitedHealth','UPS','US Bancorp','Verizon','Visa','Walmart','Wells Fargo','Xerox','Yahoo','Other'] },
                { key: 'clientName',    label: 'Client Name',     type: 'multiselect', options: ['Accenture','Adobe','Airbnb','Amazon','American Airlines','Apple','AT&T','Bank of America','Best Buy','Boeing','Capital One','Cisco','Citigroup','Coca-Cola','Comcast','CVS Health','Dell','Delta Air Lines','Deloitte','Disney','eBay','ExxonMobil','Facebook','FedEx','Ford','General Electric','General Motors','Goldman Sachs','Google','HP','IBM','Intel','J.P. Morgan','Johnson & Johnson','JPMorgan Chase','KPMG','Lockheed Martin','McDonald\'s','McKinsey','Merck','MetLife','Microsoft','Morgan Stanley','Netflix','Nike','Oracle','PepsiCo','Pfizer','Procter & Gamble','Raytheon','Salesforce','Samsung','SAP','Siemens','Sony','Sprint','Target','Tesla','Texas Instruments','The Home Depot','Twitter','UnitedHealth','UPS','US Bancorp','Verizon','Visa','Walmart','Wells Fargo','Xerox','Yahoo','Other'] },
              ];
              return l2bFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'l2b'));
            })()}

            {/* ── TESTBOARD Custom Fields ───────────────────────────────── */}
            {issue.spaceKey === 'TESTBOARD' && (() => {
              const testFields: { key: string; label: string; type: 'select' | 'multiselect' | 'text'; options?: string[] }[] = [
                { key: 'workType',         label: 'Work Type',         type: 'select',      options: ['Test','Task','Sub-task','Story','Bug','Epic','Test Set','Test Plan','Test Execution','Precondition'] },
                { key: 'productType',      label: 'Product Type',      type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'combination',      label: 'Combination',       type: 'multiselect', options: ['Box - OneDrive','Box - SharePoint','Box - Teams','Box - Google Drive','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox - Google Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive to MyDrive','Shared Drive - Shared Drive','Shared Drive - Onedrive','Shared Drive - SharePoint','Egnyte - Onedrive','Egnyte - SharePoint','NFS - Onedrive','NFS - SharePoint','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Teams to Slack','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Other','Others'] },
                { key: 'testEnvironment',  label: 'Test Environment',  type: 'text' },
                { key: 'manageClientName', label: 'Manage Client Name',type: 'multiselect', options: ['ab-inbev','cloudfuze','MarmicFire','global-v','manypets','medifast','cms','epiq-global','nfl','365datacenters','icf','concertai','utopia','hyland','bluebeaminc','cadence','manhattanassociates','noahmedical','insight','kbcadvisors','warnermedia','aresmanagement','exactsciences','nextiva','gearbox','nozominetworks','casepoint','trevitherapeutics','restorixhealth','getweave','bossdesign','onespan','lgads','savvymoney','None'] },
                { key: 'customerPlan',     label: 'Customer Plan',     type: 'multiselect', options: ['Starter','Professional','Enterprise','Custom','Trial','None'] },
                { key: 'testStatus',       label: 'Test Status',       type: 'select',      options: ['Open','In Progress','Pass','Fail','Blocked','Not Executed','Skipped'] },
              ];
              return testFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'test'));
            })()}

            {/* ── L3B Custom Fields ─────────────────────────────────────── */}
            {issue.spaceKey === 'L3BOARD' && (() => {
              // Root Cause & Fix Description shown in main body (below Linked Work Items)
              const l3bFields: { key: string; label: string; type: 'select' | 'multiselect'; options?: string[] }[] = [
                { key: 'productType', label: 'Product Type', type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'productionTicket', label: 'Production Ticket', type: 'select', options: ['Operational Support','Code Fixes','Permanent Fix'] },
                { key: 'projectPool',    label: 'Project Pool',    type: 'select',      options: ['ENT', 'SMB'] },
                { key: 'combination',    label: 'Combination',     type: 'multiselect', options: ['Box - OneDrive','Box - SharePoint','Box - Teams','Box - Google Drive','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox - Google Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive to MyDrive','Shared Drive - Shared Drive','Shared Drive - Onedrive','Shared Drive - SharePoint','Egnyte - Onedrive','Egnyte - SharePoint','NFS - Onedrive','NFS - SharePoint','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Teams to Slack','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Other','Others'] },
                { key: 'projectManager', label: 'Project Manager',  type: 'multiselect', options: projectManagerOptions },
                { key: 'customerName',   label: 'Customer Name',    type: 'multiselect', options: ['Accenture','Adobe','Airbnb','Amazon','American Airlines','Apple','AT&T','Bank of America','Best Buy','Boeing','Capital One','Cisco','Citigroup','Coca-Cola','Comcast','CVS Health','Dell','Delta Air Lines','Deloitte','Disney','eBay','ExxonMobil','Facebook','FedEx','Ford','General Electric','General Motors','Goldman Sachs','Google','HP','IBM','Intel','J.P. Morgan','Johnson & Johnson','JPMorgan Chase','KPMG','Lockheed Martin','McDonald\'s','McKinsey','Merck','MetLife','Microsoft','Morgan Stanley','Netflix','Nike','Oracle','PepsiCo','Pfizer','Procter & Gamble','Raytheon','Salesforce','Samsung','SAP','Siemens','Sony','Sprint','Target','Tesla','Texas Instruments','The Home Depot','Twitter','UnitedHealth','UPS','US Bancorp','Verizon','Visa','Walmart','Wells Fargo','Xerox','Yahoo','Other'] },
                { key: 'clientName',     label: 'Client Name',      type: 'multiselect', options: ['Accenture','Adobe','Airbnb','Amazon','American Airlines','Apple','AT&T','Bank of America','Best Buy','Boeing','Capital One','Cisco','Citigroup','Coca-Cola','Comcast','CVS Health','Dell','Delta Air Lines','Deloitte','Disney','eBay','ExxonMobil','Facebook','FedEx','Ford','General Electric','General Motors','Goldman Sachs','Google','HP','IBM','Intel','J.P. Morgan','Johnson & Johnson','JPMorgan Chase','KPMG','Lockheed Martin','McDonald\'s','McKinsey','Merck','MetLife','Microsoft','Morgan Stanley','Netflix','Nike','Oracle','PepsiCo','Pfizer','Procter & Gamble','Raytheon','Salesforce','Samsung','SAP','Siemens','Sony','Sprint','Target','Tesla','Texas Instruments','The Home Depot','Twitter','UnitedHealth','UPS','US Bancorp','Verizon','Visa','Walmart','Wells Fargo','Xerox','Yahoo','Other'] },
              ];
              return l3bFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'l3b'));
            })()}

            {/* ── CFMBOARD (Service Management) Custom Fields ──────────── */}
            {issue.spaceKey === 'CFMBOARD' && (() => {
              const CFM_COMBO_OPTIONS = ['Box - OneDrive','Box - SharePoint','Box - Teams','Box - Google Drive','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox - Google Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive to MyDrive','Shared Drive - Shared Drive','Shared Drive - Onedrive','Shared Drive - SharePoint','Egnyte - Onedrive','Egnyte - SharePoint','NFS - Onedrive','NFS - SharePoint','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Teams to Slack','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Other','Others'];
              const cfmFields: { key: string; label: string; type: 'select' | 'multiselect' | 'text'; options?: string[] }[] = [
                { key: 'workType',         label: 'Work Type',          type: 'select',      options: ['Task','Bug','Story','Epic','Sub-task','Demo','POC','Emailed Request','Technical Assistance','Security Assistance'] },
                { key: 'productType',      label: 'Product Type',       type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'combination',      label: 'Combination',        type: 'multiselect', options: CFM_COMBO_OPTIONS },
                { key: 'manageClientName', label: 'Manage Client Name', type: 'text' },
                { key: 'customerPlan',     label: 'Customer Plan',      type: 'text' },
                { key: 'testEnvironment',  label: 'Environment',        type: 'text' },
              ];
              return cfmFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'cfm'));
            })()}

            {/* ── L1B Custom Fields — also shown for dept-queue tickets (Migration/QA/Dev/etc),
                 or for any ticket that already has one of these fields set (e.g. created
                 manually without picking a department — department and these fields are
                 independent, so a missing department shouldn't hide saved values) ── */}
            {(issue.spaceKey === 'L1BOAR' || !!(issue as any).current_department
              || !!(issue as any).productType || !!(issue as any).combination || !!(issue as any).projectManager
              || !!(issue as any).customerName || !!(issue as any).clientName || !!(issue as any).productionTicket) && (() => {
              // Exact options from Jira CFITS customfield_10236
              const L1_COMBO_OPTIONS = ['Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','My Drive - My Drive','MyDrive - MyDrive','Shared Drive- Shared Drive','Shared Drive- SharePoint ','Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','Box - Citrix','DropBox - Azure','Dropbox - Box','DropBox - Egnyte','Citrix - Citrix','Shared Drive - Egnyte','Shared Drive - Onedrive','SharePoint -  Shared Drive','SharePoint - Mydrive','SharePoint - SharePoint ','SharePoint - Egnyte','NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive','NFS - Blob','OneDrive - Amazon S3','Box - Amazon S3','Share Point - Amazon S3','Shared Drive - Amazon S3','Sharefile - Amazon S3','SharePoint - Azure','Shared Drive - Azure','Sharefile - Azure','Egnyte - Azure','Egnyte - Dropbox','Amazon S3 - SharePoint','Onedrive - Onedrive','Onedrive - MyDrive','Amazon workdocs - NFS','Slack to Slack','Chat to Chat','Teams to Teams','Meta to Chat','Meta to Viva','Meta to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail','Other','Amazon workdocs - Onedrive/SharePoint','MyDrive to MyDrive','ShareFile to SharePoint','ShareFile to ShareDrive','Drive Change','Box - Microsoft','Chat to Team','Teams to Slack','Chat To Slack'];
              // Exact options from Jira CFITS customfield_10883
              const L1_CLIENT_OPTIONS = ['ab-inbev','cloudfuze','MarmicFire','global-v','manypets','medifast','cms','epiq-global','computer_headquarters','groundedpackaging','nfl','realtimecloudservicesllc','capmation/aaron.salazar@capmation.com','365datacenters','icf','amputeecoalitionofamerica','concertai','xica','digantararesearchandtechnologiespvtltd','utopia','oassetmanagement','hyland','bluebeaminc','secloudexperts','tandemengineeringgroup','astoundbroadband','cadence','manhattanassociates','ovo','noahmedical','lighthouselearning','insight','roccoforte','phillipsexeteracademy','kbcadvisors','palmettotechnologygroup','convergetechnologysolutions','traditionone','tvsebike','alphabest','cheilagencynetwork','steelecanvasbasket','viasuninternal','rpmtechnologies','caseware','foundationcitizengo','curtlandryministries','nferenceinc.(pramana)','aplazame','alexandriarealeestateequitiesinc','warnermedia','atlasprimary','cuorementelab','curtlandryindustries','aresmanagement','kizantechnologies','instituteofinternationaleducation(iie)','ivyrehabnetworkinc','adventinternationalltd','exactsciencescorporation','glenno.hawbaker','barrattassetmanagementllc','aqueity','ontarionursesassociation','xavier','nationalgeographic','harvardbusinesspublishing','thirdpackettechnologies','butlercohen','alliancetechnologysolutions','Washington Post','schott','roccoforte&family','wegochemicalgroup','pilottravelcenters','aptlogix','nextiva','gearboxsoftware','nozominetworks','twelvebenefitcorporation','casepoint','jamessteelelaw','trevitherapeutics','restorixhealth','wheeleezinc','getweave','None','regala_consulting','binaryevolution','softmax','gearbox','nubius','IVYREHAB-Network-Inc.','MIG','goh-inc','bossdesigncenter','onespan','lgads','savvymoney','phoenixgamesholding','todaydentalnetwork','phillipseexeter','cheil','Chryselis','papereducation','synergygatewayverified','blackeducatordevelopment','morrisconsultinggroup','convergetechnologies','tunneltotowersfoundation','gadero','wasteprosUSA','krishservices','ForvisMazars'];
              const l1bFields: { key: string; label: string; type: 'select' | 'multiselect' | 'tags'; options?: string[]; allowOther?: boolean }[] = [
                { key: 'productType',    label: 'Product Type',    type: 'select',      options: ['Content Migration','Message Migration','Email Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'productionTicket', label: 'Production Ticket', type: 'select',  options: ['Operational Support','Code Fixes','Permanent Fix'] },
                { key: 'projectPool',    label: 'Project Pool',    type: 'select',      options: ['ENT', 'SMB'] },
                { key: 'combination',    label: 'Combination',     type: 'multiselect', options: L1_COMBO_OPTIONS },
                { key: 'projectManager', label: 'Project Manager', type: 'multiselect', options: projectManagerOptions },
                { key: 'customerName',   label: 'Customer Name',   type: 'multiselect', options: ['Ab-Inbev','CloudFuze','CMS','Epiq_Global','EPIQ-GLOBAL','Global-V','Manypets','MarmicFire','NoahMedical','Thirdpacket'] },
                { key: 'clientName',     label: 'Client Name',     type: 'multiselect', options: L1_CLIENT_OPTIONS },
                { key: 'infraIssueType', label: 'Infra Issue Type', type: 'select',     options: INFRA_ISSUE_TYPES, allowOther: true },
              ];
              return l1bFields.map(({ key, label, type, options, allowOther }) => renderCustomField(key, label, type, options, 'l1b', allowOther));
            })()}

            {/* ── INFRABOARD Custom Fields ─────────────────────────────── */}
            {issue.spaceKey === 'INFRABOARD' && (() => {
              const IB_COMBO_OPTIONS = ['Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','MyDrive to MyDrive','My Drive - My Drive','MyDrive - MyDrive','Shared Drive- Shared Drive','Shared Drive- SharePoint','Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail','Onedrive - Onedrive','Other','Drive Change','Box - Microsoft','Teams to Slack','Chat To Slack'];
              const ibFields: { key: string; label: string; type: 'select' | 'multiselect'; options: string[] }[] = [
                { key: 'productType', label: 'Product Type', type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'combination', label: 'Combination',  type: 'multiselect', options: IB_COMBO_OPTIONS },
              ];
              return ibFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'ib'));
            })()}

            {/* ── QABOAR Custom Fields ──────────────────────────────────── */}
            {issue.spaceKey === 'QABOAR' && (() => {
              const QAB_COMBO_OPTIONS = ['Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','MyDrive to MyDrive','My Drive - My Drive','MyDrive - MyDrive','Shared Drive- Shared Drive','Shared Drive- SharePoint','Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail','Onedrive - Onedrive','Other','Drive Change','Box - Microsoft','Teams to Slack','Chat To Slack'];
              const qabFields: { key: string; label: string; type: 'select' | 'multiselect'; options: string[] }[] = [
                { key: 'productType', label: 'Product Type', type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'combination', label: 'Combination',  type: 'multiselect', options: QAB_COMBO_OPTIONS },
              ];
              return qabFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'qab'));
            })()}

            {/* ── PSMBOARD Custom Fields ────────────────────────────────── */}
            {issue.spaceKey === 'PSMBOARD' && (() => {
              const PSM_COMBO_OPTIONS = ['Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','My Drive - My Drive','MyDrive - MyDrive','Shared Drive- Shared Drive','Shared Drive- SharePoint ','Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','Box - Citrix','DropBox - Azure','Dropbox - Box','DropBox - Egnyte','Citrix - Citrix','Shared Drive - Egnyte','Shared Drive - Onedrive','SharePoint -  Shared Drive','SharePoint - Mydrive','SharePoint - SharePoint ','SharePoint - Egnyte','NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive','OneDrive - Amazon S3','Box - Amazon S3','Share Point - Amazon S3','Shared Drive - Amazon S3','Sharefile - Amazon S3','SharePoint - Azure','Shared Drive - Azure','Sharefile - Azure','Egnyte - Azure','Egnyte - Dropbox','Amazon S3 - SharePoint','Onedrive - Onedrive','Onedrive - MyDrive','Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail','Other','Drive Change','Box - Microsoft','Teams to Slack','Chat To Slack','MyDrive to MyDrive','ShareFile to SharePoint','ShareFile to ShareDrive'];
              const psmFields: { key: string; label: string; type: 'select' | 'multiselect'; options: string[] }[] = [
                { key: 'productType', label: 'Product Type', type: 'select',      options: ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'] },
                { key: 'combination', label: 'Combination',  type: 'multiselect', options: PSM_COMBO_OPTIONS },
              ];
              return psmFields.map(({ key, label, type, options }) => renderCustomField(key, label, type, options, 'psm'));
            })()}

            {/* Custom Fields — skip department-routing fields (handled by dedicated DepartmentField above) */}
            {(() => {
              // Known options for migrated fields that don't store options in DB
              const KNOWN_CF_OPTIONS: Record<string, string[]> = {
                'Product Type':    ['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others'],
                'Work Type':       ['New','Ongoing','Renewal','Upsell','Downgrade','Others'],
                'Project Manager': projectManagerOptions,
                'Combination':     [
                  'Box - OneDrive','Box - SharePoint','Box - MyDrive','Box - Shared Drive','Box - Dropbox','Box - Box','Box - Microsoft',
                  'Confluence - SharePoint','Dropbox - Onedrive','Dropbox - SharePoint','Dropbox- MyDrive','Dropbox - Shared Drive','Dropbox - Box','DropBox - Azure','DropBox - Egnyte',
                  'MyDrive - Onedrive','MyDrive - SharePoint','MyDrive - Dropbox','MyDrive - Egnyte','MyDrive - Box','MyDrive to MyDrive','My Drive - My Drive','MyDrive - MyDrive',
                  'Shared Drive- Shared Drive','Shared Drive- SharePoint','Shared Drive - Onedrive','Shared Drive - Egnyte','Shared Drive - Azure',
                  'Citrix - OneDrive','Citrix - SharePoint','Citrix - MyDrive','Citrix - Shared Drive','Citrix - Citrix',
                  'Egnyte - Onedrive','Egnyte - SharePoint','Egnyte - MyDrive','Egnyte - Shared Drive','Egnyte - Azure','Egnyte - Dropbox',
                  'NFS - Onedrive','NFS - SharePoint','NFS - MyDrive','NFS - Shared Drive',
                  'OneDrive - Amazon S3','Box - Amazon S3','Share Point - Amazon S3','Shared Drive - Amazon S3','Sharefile - Amazon S3',
                  'SharePoint - Azure','Sharefile - Azure','Sharefile - OneDrive','Sharefile - SharePoint','Amazon S3 - SharePoint',
                  'SharePoint - Shared Drive','SharePoint - Mydrive','SharePoint - SharePoint','SharePoint - Egnyte',
                  'Onedrive - Onedrive','Onedrive - MyDrive',
                  'Slack to Slack','Chat to Chat','Teams to Teams','Slack to Teams','Slack to Chat','Teams to Chat','Chat to Teams','Teams to Slack','Chat To Slack',
                  'Gmail - Gmail','Gmail - Outlook','Outlook - Outlook','Outlook - Gmail',
                  'Meta to Chat','Meta to Viva','Meta to Teams',
                  'Amazon workdocs - NFS','Amazon workdocs - Onedrive/SharePoint',
                  'ShareFile to SharePoint','ShareFile to ShareDrive',
                  'Drive Change','Other',
                ],
              };
              const isSelectType = (ft: string) =>
                ft === 'select-single' || ft === 'radio' ||
                ft === 'Select List (single choice)' || ft === 'Select List (multiple choices)' ||
                ft === 'select-multi' || ft === 'Checkboxes' || ft === 'Radio Buttons';
              const isMultiType = (ft: string) =>
                ft === 'select-multi' || ft === 'Select List (multiple choices)' || ft === 'Checkboxes';
              const isUserType = (ft: string) => ft === 'User' || ft === 'user';

              // Skip fields already rendered in the l1bFields section above (native columns)
              const ALREADY_SHOWN = new Set(Object.keys(NATIVE_FIELD_MAP));
              return customFields.filter(cf => !pinnedFields.includes(`cf_${cf.id}`) && cf.fieldType !== 'department-routing' && cf.type !== 'department-routing' && !ALREADY_SHOWN.has(cf.name)).map(cf => {
                // Use fieldType or type (mock stores as 'type', DB stores as 'fieldType')
                const effectiveType = cf.fieldType || cf.type || '';
                // Merge DB options with known options fallback
                const fieldOptions: string[] = (cf.options?.length ? cf.options : KNOWN_CF_OPTIONS[cf.name]) || [];
                const isSelect = isSelectType(effectiveType);
                const isMulti  = isMultiType(effectiveType);
                // For native columns, read value from issue object, not customFieldValues
                const nativeKey = NATIVE_FIELD_MAP[cf.name];
                const nativeVal = nativeKey ? ((issue as any)[nativeKey] || '') : '';
                const currentVal = customFieldValues[cf.id] || nativeVal || '';

              return (
              <PropRow key={cf.id} label={cf.name} onPin={() => togglePin(`cf_${cf.id}`)}>
                {editingCustomField === cf.id ? (
                  <div className="flex flex-wrap items-center gap-1.5 px-1.5 py-1" onClick={e => e.stopPropagation()}>
                    {effectiveType === 'date' ? (
                      <input type="date" value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)}
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none" autoFocus />
                    ) : isUserType(effectiveType) && fieldOptions.length > 0 ? (
                      <select value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none bg-white">
                        <option value="">None</option>
                        {fieldOptions.map((name: string) => <option key={name} value={name}>{name}</option>)}
                      </select>
                    ) : effectiveType === 'department-routing' && fieldOptions.length > 0 ? (
                      <select value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none bg-white">
                        <option value="">None</option>
                        {fieldOptions.map((opt: string) => {
                          const deptName = String(opt).split('|')[0].trim();
                          return <option key={opt} value={deptName}>{deptName}</option>;
                        })}
                      </select>
                    ) : isSelect && fieldOptions.length > 0 ? (
                      <select value={customFieldEditValue} onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none bg-white">
                        <option value="">None</option>
                        {fieldOptions.map((opt: string) => <option key={opt} value={opt}>{opt}</option>)}
                      </select>
                    ) : (
                      <input type={cf.fieldType === 'number' ? 'number' : 'text'} value={customFieldEditValue}
                        onChange={e => setCustomFieldEditValue(e.target.value)} autoFocus
                        className="border border-blue-400 rounded px-2 py-0.5 text-sm focus:outline-none w-28"
                        onKeyDown={e => { if (e.key === 'Escape') setEditingCustomField(null); }} />
                    )}
                    <button onClick={() => saveCustomFieldValue(cf.id, nativeKey, customFieldEditValue)} disabled={savingCustomField}
                      title="Save" aria-label={`Save ${cf.name}`} className="text-blue-600 disabled:opacity-40"><Check size={13} /></button>
                    <button onClick={() => setEditingCustomField(null)} title="Cancel" aria-label="Cancel" className="text-gray-400"><X size={13} /></button>
                    {customFieldSaveError && <span className="basis-full text-[11px] text-red-600">{customFieldSaveError}</span>}
                  </div>
                ) : (
                  (() => {
                    const slaVal = getSLAFieldDisplayValue(cf);
                    const displayVal = slaVal ? slaVal.value : (currentVal || null);
                    return (
                      <button onClick={() => { setEditingCustomField(cf.id); setCustomFieldEditValue(currentVal); }}
                        className="text-[13px] hover:bg-white rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full text-left">
                        {displayVal ? (
                          <span className={
                            slaVal
                              ? (slaVal.isBreached ? 'font-semibold text-red-600' : 'font-medium text-green-600')
                              : 'text-gray-700'
                          }>{displayVal}</span>
                        ) : <span className="text-gray-400">None</span>}
                      </button>
                    );
                  })()
                )}
              </PropRow>
              );
            });
            })()}
          </div>

          {/* Worklog Section — right sidebar, Jira-style. Single combined
              log against the whole ticket (matches real Jira), not split
              per department, per explicit request. Placed above SLAs per
              explicit request. */}
          <div className="h-px bg-gray-200 mx-4" />
          <div className="px-4 py-3">
            <button
              onClick={() => setWorklogExpanded(v => !v)}
              className="flex items-center gap-1.5 w-full mb-2.5 group"
            >
              <ChevronDown size={13} className={`transition-transform duration-150 text-gray-500 ${worklogExpanded ? '' : '-rotate-90'}`} />
              <span className="text-[12.5px] font-semibold text-gray-700 group-hover:text-gray-900">Worklog</span>
              {worklogs.length > 0 && (
                <span className="text-[10.5px] text-gray-400">({worklogs.length})</span>
              )}
            </button>

            {worklogExpanded && (() => {
              const totalMinutes = worklogs.reduce((sum: number, w: any) => sum + (w.timeSpentMinutes || 0), 0);
              const formatMinutes = (m: number) => {
                const h = Math.floor(m / 60), rem = m % 60;
                return h && rem ? `${h}h ${rem}m` : h ? `${h}h` : `${rem}m`;
              };
              return (
                <div className="rounded-md border border-gray-200 overflow-hidden">
                  <div className="flex items-center justify-between px-2.5 py-1.5 bg-gray-50">
                    {totalMinutes > 0
                      ? <span className="text-[10.5px] text-gray-500">{formatMinutes(totalMinutes)} logged</span>
                      : <span className="text-[10.5px] text-gray-400">No time logged yet</span>}
                    <button
                      onClick={() => { setWorklogFormOpen(v => !v); setWorklogError(''); }}
                      className="text-[10.5px] font-medium text-blue-600 hover:text-blue-800 transition-colors"
                    >
                      {worklogFormOpen ? 'Cancel' : '+ Log work'}
                    </button>
                  </div>

                  {worklogFormOpen && (
                    <div className="px-2.5 py-2 space-y-1.5 bg-blue-50/40">
                      <div>
                        <label className="block text-[10px] font-medium text-gray-500 mb-0.5">Time spent</label>
                        <input
                          type="text" placeholder={TIME_SPENT_PLACEHOLDER}
                          value={worklogHours} onChange={(e) => setWorklogHours(e.target.value)}
                          className="w-full rounded border border-gray-300 px-1.5 py-1 text-[11.5px] outline-none focus:border-blue-500"
                        />
                        <p className="text-[10px] text-gray-400 mt-0.5">{TIME_SPENT_HINT}</p>
                      </div>
                      <div>
                        <label className="block text-[10px] font-medium text-gray-500 mb-0.5">Date</label>
                        <input
                          type="date" value={worklogDate} onChange={(e) => setWorklogDate(e.target.value)}
                          className="w-full rounded border border-gray-300 px-1.5 py-1 text-[11px] outline-none focus:border-blue-500"
                        />
                      </div>
                      <textarea
                        placeholder="What did you work on? (optional)"
                        value={worklogDesc} onChange={(e) => setWorklogDesc(e.target.value)}
                        rows={2}
                        className="w-full rounded border border-gray-300 px-2 py-1 text-[11.5px] outline-none focus:border-blue-500 resize-none"
                      />
                      {worklogError && <p className="text-[11px] text-red-600">{worklogError}</p>}
                      <button
                        onClick={() => handleAddWorklog()}
                        disabled={worklogSubmitting}
                        className="w-full rounded bg-blue-600 px-2 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
                      >
                        {worklogSubmitting ? 'Logging…' : 'Log work'}
                      </button>
                    </div>
                  )}

                  {worklogs.length === 0 ? (
                    <p className="px-2.5 py-3 text-[11px] text-gray-400 text-center">No work logged yet</p>
                  ) : (
                    <div className="divide-y divide-gray-100">
                      {worklogs.map((w: any) => (
                        <div key={w.id} className="flex items-start justify-between px-2.5 py-1.5">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[11px] font-medium text-gray-700">{w.authorName || 'Unknown'}</span>
                              <span className="text-[10.5px] font-medium text-blue-700 bg-blue-50 border border-blue-100 rounded px-1 py-0.5">
                                {formatMinutes(w.timeSpentMinutes || 0)}
                              </span>
                              <span className="text-[10.5px] text-gray-400">{formatWorklogWhen(w.workDate, w.createdAt, formatJiraDateTime)}</span>
                            </div>
                            {w.description && <p className="text-[11px] text-gray-500 mt-0.5 break-words">{w.description}</p>}
                            {pendingWorklogDeleteId === w.id && worklogDeleteError && <p className="text-[10.5px] text-red-600 mt-0.5">{worklogDeleteError}</p>}
                          </div>
                          {(user?.role === 'admin' || w.authorId === user?.id) && (pendingWorklogDeleteId === w.id ? (
                            <span className="flex items-center gap-1.5 flex-shrink-0 ml-1.5 text-[11px]">
                              <span className="text-gray-600">Delete?</span>
                              <button onClick={() => handleDeleteWorklog(w.id)} className="font-semibold text-red-600 hover:underline">Yes</button>
                              <button onClick={() => { setPendingWorklogDeleteId(null); setWorklogDeleteError(''); }} className="text-gray-500 hover:underline">No</button>
                            </span>
                          ) : (
                            <button onClick={() => { setPendingWorklogDeleteId(w.id); setWorklogDeleteError(''); }} className="p-1 text-gray-300 hover:text-red-500 flex-shrink-0 ml-1" title="Delete worklog" aria-label="Delete worklog">
                              <X size={14} />
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* SLA Section — Jira style */}
          {issue.sla && issue.sla.length > 0 && (
            <SlaPanel
              issue={issue}
              slaExpanded={slaExpanded}
              setSlaExpanded={setSlaExpanded}
              user={user}
              slaWaiverBusyId={slaWaiverBusyId}
              handleSlaWaiver={handleSlaWaiver}
              viewDept={viewDeptParam}
              waiverUi={{
                pending: slaWaiverPending,
                reason: slaWaiverReason,
                setReason: setSlaWaiverReason,
                error: slaWaiverError,
                confirm: confirmSlaWaiver,
                cancel: () => { setSlaWaiverPending(null); setSlaWaiverError(''); },
              }}
            />
          )}

          {/* Timestamps */}
          <div className="h-px bg-gray-200 mx-4" />
          <div className="px-4 py-3 space-y-1">
            <p className="text-[11px] text-gray-400">Created · {formatJiraDateTime(issue.createdAt)}</p>
            <p className="text-[11px] text-gray-400">Updated · {formatJiraDateTime(issue.updatedAt)}</p>
            {issue.resolvedAt && <p className="text-[11px] text-gray-400">Resolved · {formatJiraDateTime(issue.resolvedAt)}</p>}
          </div>
        </div>
      </div>

      {/* ── Create Subtask Modal (removed — now inline) ── */}
      {false && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={() => !subtaskSaving && setShowSubtaskModal(false)} />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-lg mx-4 overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
              <div>
                <h2 className="text-[15px] font-bold text-gray-900">Create subtask</h2>
                <p className="text-[12px] text-gray-500 mt-0.5">
                  Parent: <span className="font-semibold text-blue-600">{issueKey}</span>
                  {' · '}{issue.summary?.slice(0, 40)}{(issue.summary?.length ?? 0) > 40 ? '…' : ''}
                </p>
              </div>
              <button onClick={() => setShowSubtaskModal(false)} disabled={subtaskSaving}
                className="w-8 h-8 rounded-lg hover:bg-gray-100 flex items-center justify-center text-gray-400 hover:text-gray-600 transition-colors">
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-4">
              {/* Summary */}
              <div>
                <label className="block text-[12px] font-semibold text-gray-600 mb-1.5">
                  Summary <span className="text-red-500">*</span>
                </label>
                <input
                  autoFocus
                  value={subtaskSummary}
                  onChange={e => setSubtaskSummary(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) handleCreateSubtask(); }}
                  placeholder="What needs to be done?"
                  className="w-full px-3 py-2.5 border border-gray-300 rounded-xl text-[13.5px] text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-shadow"
                />
              </div>

              {/* Type + Priority row */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-semibold text-gray-600 mb-1.5">Issue type</label>
                  <select
                    value={subtaskType}
                    onChange={e => setSubtaskType(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-[13px] text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                  >
                    <option value="subtask">Sub-task</option>
                    <option value="task">Task</option>
                    <option value="bug">Bug</option>
                    <option value="story">Story</option>
                    <option value="improvement">Improvement</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-gray-600 mb-1.5">Priority</label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setSubtaskPriorityOpen(p => !p)}
                      className="w-full flex items-center gap-2 px-3 py-2 border border-gray-300 rounded-xl text-[13px] text-gray-800 bg-white hover:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                    >
                      <PriorityIcon priority={subtaskPriority} size={14} />
                      <span className="flex-1 text-left">{getPriorityMeta(subtaskPriority).label}</span>
                      <ChevronDown size={13} className="text-gray-400" />
                    </button>
                    {subtaskPriorityOpen && (
                      <>
                        <div className="fixed inset-0 z-[10000]" onClick={() => setSubtaskPriorityOpen(false)} />
                        <div className="absolute left-0 top-full mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-xl z-[10001] py-1 overflow-hidden">
                          {selectablePriorities.map(p => (
                            <button
                              key={p.value}
                              type="button"
                              onClick={() => { setSubtaskPriority(p.value); setSubtaskPriorityOpen(false); }}
                              className={`w-full flex items-center gap-2.5 px-3 py-2 text-[13px] hover:bg-gray-50 transition-colors ${subtaskPriority === p.value ? 'bg-blue-50 font-semibold' : 'text-gray-700'}`}
                            >
                              <PriorityIcon priority={p.value} size={14} />
                              <span style={{ color: p.color }}>{p.label}</span>
                              {subtaskPriority === p.value && <Check size={13} className="ml-auto text-blue-600" />}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Assignee */}
              <div>
                <label className="block text-[12px] font-semibold text-gray-600 mb-1.5">Assignee</label>
                <select
                  value={subtaskAssigneeId || ''}
                  onChange={e => setSubtaskAssigneeId(e.target.value || null)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-xl text-[13px] text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                >
                  <option value="">Unassigned</option>
                  {spaceMembers.map(m => (
                    <option key={m.id} value={m.id}>
                      {m.firstName} {m.lastName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Footer */}
            <div className="px-6 pb-5 flex gap-3 justify-end border-t border-gray-100 pt-4">
              <button
                onClick={() => setShowSubtaskModal(false)}
                disabled={subtaskSaving}
                className="px-4 py-2 rounded-xl border border-gray-300 text-[13px] font-semibold text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateSubtask}
                disabled={!subtaskSummary.trim() || subtaskSaving}
                className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-semibold transition-colors disabled:opacity-50 flex items-center gap-2"
              >
                {subtaskSaving
                  ? <><div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />Creating…</>
                  : <><Plus size={14} />Create subtask</>
                }
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Confirmation Modal (admin only) ── */}
      {/* Mandatory fields validation modal */}
      {mandatoryModal && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" style={{ background: 'rgba(9,30,66,0.54)' }}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="flex items-center gap-3 px-6 pt-6 pb-4 border-b border-gray-100">
              <div className="w-10 h-10 rounded-full bg-orange-100 flex items-center justify-center flex-shrink-0">
                <AlertTriangle size={18} className="text-orange-600" />
              </div>
              <div>
                <h3 className="text-[15px] font-bold text-gray-900">Required fields missing</h3>
                <p className="text-[12.5px] text-gray-500 mt-0.5">
                  {mandatoryModal.context === 'department'
                    ? 'Complete all required fields before changing the department.'
                    : 'Complete all required fields before resolving this ticket.'}
                </p>
              </div>
            </div>
            <div className="px-6 py-4">
              <p className="text-[13px] text-gray-700 mb-3">
                The following fields are mandatory and must be filled before {mandatoryModal.context === 'department' ? 'changing the department' : 'resolving this ticket'}:
              </p>
              <ul className="space-y-2">
                {mandatoryModal.missingFields.map(field => (
                  <li key={field} className="flex items-center gap-2.5 px-3 py-2 bg-red-50 border border-red-100 rounded-lg">
                    <span className="w-1.5 h-1.5 rounded-full bg-red-500 flex-shrink-0" />
                    <span className="text-[13px] font-semibold text-red-700">{field}</span>
                    <span className="text-[12px] text-red-500 ml-auto">This field is mandatory</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex justify-end gap-3 px-6 py-4 bg-gray-50 border-t border-gray-100">
              <button onClick={() => {
                // Take the user straight to the first missing field and open its editor.
                const first = (mandatoryModal.missingFields[0] || '').trim().toLowerCase();
                setMandatoryModal(null);
                if (!first) return;
                setTimeout(() => {
                  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-prop-label]'))
                    .find(el => (el.getAttribute('data-prop-label') || '').trim().toLowerCase() === first);
                  if (!row) return;
                  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  row.querySelector<HTMLButtonElement>('[data-prop-value] button:not([disabled])')?.click();
                }, 50);
              }}
                className="px-4 py-2 text-[13px] font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-white transition-colors">
                Go back &amp; fill fields
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mandatory worklog before ANY status change on a dept-queue ticket */}
      {worklogRequiredModal && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" style={{ background: 'rgba(9,30,66,0.54)' }}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="flex items-center gap-3 px-6 pt-6 pb-4 border-b border-gray-100">
              <div className="w-10 h-10 rounded-full bg-orange-100 flex items-center justify-center flex-shrink-0">
                <AlertTriangle size={18} className="text-orange-600" />
              </div>
              <div>
                <h3 className="text-[15px] font-bold text-gray-900">Log work before continuing</h3>
                <p className="text-[12.5px] text-gray-500 mt-0.5">
                  Log time against this ticket before changing its status.
                </p>
              </div>
            </div>
            <div className="px-6 py-4 space-y-3">
              {worklogGateError && (
                <p className="text-[12.5px] text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{worklogGateError}</p>
              )}
              <div>
                <label className="block text-[11.5px] font-semibold text-gray-500 mb-1">Time spent *</label>
                <input
                  autoFocus
                  value={worklogGateHours}
                  onChange={(e) => setWorklogGateHours(e.target.value)}
                  placeholder={TIME_SPENT_PLACEHOLDER}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-gray-500 mb-1">Date</label>
                <input
                  type="date"
                  value={worklogGateDate}
                  onChange={(e) => setWorklogGateDate(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-gray-500 mb-1">Description (optional)</label>
                <textarea
                  value={worklogGateDesc}
                  onChange={(e) => setWorklogGateDesc(e.target.value)}
                  rows={2}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-3 px-6 py-4 bg-gray-50 border-t border-gray-100">
              <button
                onClick={() => { setWorklogRequiredModal(null); setWorklogGateError(''); }}
                className="px-4 py-2 text-[13px] font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-white transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleWorklogGateSubmit}
                disabled={worklogGateSubmitting}
                className="px-4 py-2 text-[13px] font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                {worklogGateSubmitting ? 'Logging…' : 'Log work & continue'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeptChange && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-2xl w-[380px] overflow-hidden">
            <div className="h-1 bg-gradient-to-r from-amber-400 to-orange-500" />
            <div className="px-6 py-5">
              <h3 className="text-[15px] font-semibold text-gray-900 mb-1">Change Department?</h3>
              <p className="text-[13px] text-gray-600 mt-2 leading-relaxed">
                Are you sure you want to change the department to <span className="font-semibold text-blue-700">{pendingDeptChange.dept.name}</span>?
              </p>
              <div className="flex items-center justify-end gap-2 mt-5">
                <button
                  onClick={() => setPendingDeptChange(null)}
                  className="px-4 py-1.5 text-[13px] text-gray-600 hover:text-gray-800 rounded-lg hover:bg-gray-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => { const fn = pendingDeptChange.execute; setPendingDeptChange(null); fn(); }}
                  className="px-4 py-1.5 text-[13px] font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  Yes, Change Department
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {deptBlockModal && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" style={{ background: 'rgba(9,30,66,0.54)' }}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="flex items-center gap-3 px-6 pt-6 pb-4 border-b border-gray-100">
              <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center flex-shrink-0">
                <AlertTriangle size={18} className="text-amber-600" />
              </div>
              <div>
                <h3 className="text-[15px] font-bold text-gray-900">Status change required</h3>
                <p className="text-[12.5px] text-gray-500 mt-0.5">You must change the status first.</p>
              </div>
            </div>
            <div className="px-6 py-4">
              <p className="text-[13.5px] text-gray-600 leading-relaxed">
                Please change the status to{' '}
                <span className="font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">Waiting for Dev</span>{' '}
                before changing the department.
              </p>
            </div>
            <div className="flex justify-end px-6 py-4 bg-gray-50 border-t border-gray-100">
              <button onClick={() => setDeptBlockModal(false)}
                className="px-5 py-2 text-[13px] font-semibold text-white bg-gray-900 rounded-lg hover:bg-gray-700 transition-colors">
                OK, got it
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteModal && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" style={{ background: 'rgba(9,30,66,0.54)' }}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            {/* Header */}
            <div className="flex items-center gap-3 px-6 pt-6 pb-4">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
                <Trash2 size={18} className="text-red-600" />
              </div>
              <div>
                <h2 className="text-base font-bold text-gray-900">Delete ticket?</h2>
                <p className="text-sm text-gray-500 mt-0.5">Ticket <span className="font-semibold text-gray-700">{issue.cfKey ?? issue.key}</span></p>
              </div>
            </div>

            {/* Body */}
            <div className="px-6 pb-5">
              <p className="text-sm text-gray-600 leading-relaxed">
                This will permanently delete <span className="font-semibold text-gray-800">"{issue.summary}"</span> and all its comments, attachments, and history.
              </p>
              <div className="mt-3 flex items-start gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">
                <AlertTriangle size={14} className="text-red-500 mt-0.5 flex-shrink-0" />
                <p className="text-xs text-red-700 font-medium">This action cannot be undone.</p>
              </div>
              {deleteError && <p className="mt-3 text-xs text-red-600">{deleteError}</p>}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 px-6 py-4 bg-gray-50 border-t border-gray-100">
              <button
                onClick={() => { setShowDeleteModal(false); setDeleteError(''); }}
                disabled={deleting}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-60 flex items-center gap-2"
              >
                {deleting ? (
                  <><div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" /> Deleting…</>
                ) : (
                  <><Trash2 size={13} /> Delete ticket</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Lightbox modal for images in description / comments ── */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-[9999] bg-black/85 flex items-center justify-center p-4"
          onClick={() => setLightboxSrc(null)}
        >
          <a
            href={lightboxSrc}
            download={decodeURIComponent(lightboxSrc.split('/').pop() || 'image')}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-4 right-16 h-9 px-3 rounded-full bg-white/10 hover:bg-white/25 flex items-center text-white text-[13px] font-medium transition-colors"
          >
            Download
          </a>
          <button
            onClick={() => setLightboxSrc(null)}
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/10 hover:bg-white/25 flex items-center justify-center text-white transition-colors"
          >
            <X size={18} />
          </button>
          <img
            src={lightboxSrc}
            alt=""
            className="max-w-full max-h-[90vh] object-contain rounded-lg shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}

/* ===== SLA Panel =====
 * Split out from the main issue page specifically because its countdown
 * tick (setInterval, once a second) used to live as top-level state on the
 * whole page component -- every tick re-rendered the ENTIRE ticket page
 * (comments, properties, rich text editors, everything) once a second,
 * which is what made any open dropdown or an in-progress scroll visibly
 * flicker/jump. Owning `slaNow` here instead means that per-second
 * re-render is contained to just this panel. */
function SlaPanel({ issue, slaExpanded, setSlaExpanded, user, slaWaiverBusyId, handleSlaWaiver, viewDept, waiverUi }: {
  issue: any;
  slaExpanded: boolean;
  setSlaExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  user: any;
  slaWaiverBusyId: string | null;
  handleSlaWaiver: (policyId: string, waive: boolean) => void;
  viewDept?: string;
  // Inline reason/confirm step for waiving or removing a waiver (replaces prompt()/confirm()).
  waiverUi?: {
    pending: { policyId: string; waive: boolean } | null;
    reason: string;
    setReason: (v: string) => void;
    error: string;
    confirm: () => void;
    cancel: () => void;
  };
}) {
  const renderWaiverConfirm = (policyId: string) => {
    if (!waiverUi?.pending || waiverUi.pending.policyId !== policyId) return null;
    const busy = slaWaiverBusyId === policyId;
    return (
      <div className="mt-1.5 flex flex-col gap-1">
        {waiverUi.pending.waive ? (
          <input value={waiverUi.reason} onChange={e => waiverUi.setReason(e.target.value)} autoFocus
            onKeyDown={e => { if (e.key === 'Enter') waiverUi.confirm(); if (e.key === 'Escape') waiverUi.cancel(); }}
            placeholder="Optional: why is this breach being waived?"
            className="border border-gray-300 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-indigo-400 w-full" />
        ) : (
          <p className="text-[10.5px] text-gray-600">Remove this waiver? The ticket will read as breached again.</p>
        )}
        <div className="flex gap-1.5">
          <button onClick={waiverUi.confirm} disabled={busy}
            className="text-[10.5px] font-semibold bg-indigo-600 text-white px-2 py-0.5 rounded hover:bg-indigo-700 disabled:opacity-50">
            {busy ? 'Saving…' : 'Confirm'}
          </button>
          <button onClick={waiverUi.cancel} disabled={busy}
            className="text-[10.5px] text-gray-500 px-2 py-0.5 rounded hover:bg-gray-100">Cancel</button>
        </div>
        {waiverUi.error && <p className="text-[10.5px] text-red-600">{waiverUi.error}</p>}
      </div>
    );
  };
  const [slaNow, setSlaNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setSlaNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // ── helpers ────────────────────────────────────────────────────────
  const fmtTime = (d: Date) =>
    d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });

  const fmtRemaining = (ms: number) => {
    if (ms <= 0) return null;
    const totalSecs = Math.floor(ms / 1000);
    const s = totalSecs % 60;
    const totalMins = Math.floor(totalSecs / 60);
    const m = totalMins % 60;
    const h = Math.floor(totalMins / 60);
    if (h > 0) return `${h}h ${m}m remaining`;
    if (m > 0) return `${m}m ${s}s remaining`;
    return `${s}s remaining`;
  };

  // How long a department actually took to resolve a ticket, in plain
  // words -- the SLA card already computed this exact number (elapsedMs,
  // frozen at the real resolution moment) for the progress bar's fill
  // percentage, but never showed it as readable text anywhere. Start/Due
  // were the only visible times, so seeing "how long did this actually
  // take" meant manually subtracting two timestamps yourself. Unlike
  // fmtRemaining/fmtOverdue (a live countdown, never more than a few
  // hours in practice) this can span many days for a slow resolution, so
  // it rolls up into days once past 24h instead of showing "100h 30m".
  const fmtDuration = (ms: number) => {
    const totalMins = Math.max(0, Math.round(ms / 60000));
    const m = totalMins % 60;
    const totalHours = Math.floor(totalMins / 60);
    const h = totalHours % 24;
    const d = Math.floor(totalHours / 24);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  };

  const fmtOverdue = (ms: number) => {
    const totalSecs = Math.floor(Math.abs(ms) / 1000);
    const totalMins = Math.floor(totalSecs / 60);
    const m = totalMins % 60;
    const h = Math.floor(totalMins / 60);
    if (h > 0) return `${h}h ${m}m overdue`;
    if (m > 0) return `${m}m overdue`;
    return `${totalSecs}s overdue`;
  };

  const fmtGoal = (ms: number) => {
    const m = Math.round(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.round(ms / 3600000);
    if (h < 24) return `${h}h`;
    return `${Math.round(ms / 86400000)}d`;
  };

  // ── top-level SLA entries — show every SLA that applies to this ticket's dept ──
  const seen = new Set<string>();
  const dedupedEntries = (issue.sla as any[])
    .sort((a, b) => Number(b.isBreached) - Number(a.isBreached))
    .filter(s => {
      const k = s.policyId || s.policyName || s.id;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  // The API now returns a card for the ticket's CURRENT department (plus any
  // space-wide, no-dept SLAs) AND a frozen "paused" card for every OTHER
  // department this ticket has visited (see computeSLAInstancesPure). Which
  // of those someone should actually see depends on which queue's
  // perspective they're viewing from -- the same ?viewDept= convention this
  // page already uses for the Status/Assignee fields (see isHistoricalDeptView
  // above). A Migration engineer who opens a ticket that's since moved to Dev
  // (via Migration's own queue/"Worked on" list, which carries ?viewDept=Migration)
  // should see Migration's own (paused) SLA, not Dev's live one -- and vice
  // versa for whoever opens it plainly, which always reflects the ticket's
  // live current department.
  const currentDeptLower = ((issue as any).current_department || '').trim().toLowerCase();
  const viewDeptLower = (viewDept || '').trim().toLowerCase();
  const isHistoricalView = !!viewDeptLower && viewDeptLower !== currentDeptLower;
  // For a RESOLVED ticket's plain view (no ?viewDept= perspective), there's no
  // "someone else's still-running SLA" to avoid confusing a viewer with --
  // the whole multi-department journey is finished, static history. Show
  // every department's own frozen card (its own goal, its own elapsed time)
  // instead of just the one it happened to finish in, so a ticket that
  // passed through QA -> Dev -> Infra -> Migration shows all four, each
  // measured against that department's own SLA queue settings. An
  // in-progress ticket keeps the single-perspective filter below (its
  // current department's live SLA is the only one actually still ticking).
  const isResolved = issue.status?.category === 'done';
  const finalEntries = dedupedEntries.filter(s => {
    const sDeptLower = (s.deptName || '').trim().toLowerCase();
    if (!sDeptLower) return true; // space-wide SLA — always relevant regardless of perspective
    if (isResolved && !isHistoricalView) return true;
    return isHistoricalView ? sDeptLower === viewDeptLower : sDeptLower === currentDeptLower;
  });

  // Any SLA breached (live check, or resolved late)? A completed
  // ticket's due time is frozen in the past, which would read as
  // breached forever from the raw dueTime<=now fallback alone --
  // only trust that fallback for still-open entries. But the
  // backend's own s.isBreached flag now correctly stays true for a
  // ticket resolved AFTER its due time (see computeSLAInstancesPure),
  // so a late resolution should still flag this header, not just an
  // actively-open one.
  const anyBreached = finalEntries.some(s => !s.isPaused && (s.isBreached || (!s.isCompleted && new Date(s.dueTime).getTime() - slaNow <= 0)));

  return (
    <>
      <div className="h-px bg-gray-200 mx-4" />
      <div className="px-4 py-3">
        {/* Header */}
        <button
          onClick={() => setSlaExpanded(v => !v)}
          className="flex items-center gap-1.5 w-full mb-2.5 group"
        >
          <ChevronDown size={13} className={`transition-transform duration-150 ${anyBreached ? 'text-red-500' : 'text-gray-500'} ${slaExpanded ? '' : '-rotate-90'}`} />
          <span className={`text-[12.5px] font-semibold ${anyBreached ? 'text-red-600' : 'text-gray-700 group-hover:text-gray-900'}`}>SLAs</span>
          {anyBreached && (
            <span className="ml-1 flex items-center gap-1 text-[10.5px] font-bold text-red-600 bg-red-100 px-2 py-0.5 rounded-full animate-pulse">
              ⚠ BREACHED
            </span>
          )}
        </button>

        {slaExpanded && (
          <div className="space-y-2">
            {(() => {
              // Each department this ticket visited used to get its own
              // fully-bordered card -- confirmed as confusing in practice
              // (CF-32894: two separate boxes with no visual link between
              // them, each with its own Start/Due, read as "two SLAs" even
              // though it's one policy's journey through two queues). Group
              // by policy name instead and render ONE box per policy, with
              // each department as a row inside it.
              const deptAssignees: Record<string, any> = (issue as any)?.dept_assignees || {};
              // dept_assignees[dept] is kept live-synced to whatever the
              // CURRENT assignee is for as long as the dept stays current --
              // including every reassignment made in the final seconds right
              // up to a handoff. A rapid chain of reassignments right at
              // handoff time can leave that snapshot naming whoever happened
              // to be assigned for the last few seconds, not whoever actually
              // held the ticket for the bulk of that department's stint.
              // Confirmed for real on CF-34171: Giridhar K held Dev for
              // essentially its whole ~13-day stint, but a ~20-second burst
              // of reassignments during the Dev->QA handoff left
              // dept_assignees.Dev reading Sujana Manapuram, who held it for
              // about 10 seconds. For attributing a historical breach,
              // what matters is who actually held the ticket at the moment
              // this department's own SLA clock ran out (dueAt) -- found from
              // the same assignee-change history the History tab already
              // reads (issue.activity), not the handoff-time snapshot.
              const assigneeHistory = Array.isArray(issue.activity)
                ? issue.activity.filter((a: any) => a.field === 'assignee').slice().sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
                : [];
              const assigneeNameAsOf = (atMs: number): string | null => {
                let name: string | null = null;
                for (const ev of assigneeHistory) {
                  if (new Date(ev.createdAt).getTime() > atMs) break;
                  name = ev.newValue && ev.newValue !== 'None' ? ev.newValue : null;
                }
                return name;
              };
              // Each department's breach as History recorded it: the one
              // "SLA breached — <Dept> (<Name>)" entry written at the moment
              // its clock ran out, naming whoever held the ticket then (see
              // runMonitorAgentScan in jira-pg-api.ts). That's the source of
              // truth for the card too, so the two can't disagree. Working it
              // out here instead went wrong for a department that got the
              // ticket back: CF-34162 left Dev for QA and came back, so its
              // computed due time landed at 9:00 AM (counted back from the
              // second visit) and the card blamed Akhila Aenkoju, who took it
              // after the breach -- History correctly had Ravi Srivastava at
              // 12:16 PM.
              const breachEntryByDept = new Map<string, { at: Date; name: string | null }>();
              if (Array.isArray(issue.activity)) {
                for (const a of issue.activity) {
                  if (a.field !== 'sla' || typeof a.newValue !== 'string') continue;
                  const m = a.newValue.match(/^SLA breached — (.*?)(?: \((.*)\))?$/);
                  if (!m) continue;
                  const deptKey = m[1].trim().toLowerCase();
                  const at = new Date(a.createdAt);
                  const prev = breachEntryByDept.get(deptKey);
                  // The earliest one is the breach; any later ones predate
                  // the one-per-department rule.
                  if (!prev || at.getTime() < prev.at.getTime()) breachEntryByDept.set(deptKey, { at, name: m[2] || null });
                }
              }
              const entries = finalEntries.map((s: any) => {
                const startedAt = s.startedAt ? new Date(s.startedAt) : null;
                const dueAt = new Date(s.dueTime);
                const resolvedAt = s.resolvedAt ? new Date(s.resolvedAt) : null;
                const remainingMs = dueAt.getTime() - slaNow;
                const isPaused = s.isPaused === true;
                const isCompleted = s.isCompleted === true;
                // Backend flags isBreached=true for a resolved ticket too, if
                // it was resolved AFTER its due time -- distinguish "still
                // open and actively overdue right now" from "was resolved,
                // but late" so a late resolution doesn't get whitewashed
                // into a clean on-time completion just because it's done now.
                const resolvedLate = isCompleted && s.isBreached === true;
                const isBreached = !isPaused && !isCompleted && (s.isBreached || remainingMs <= 0);
                // A paused (historical) department can still have genuinely
                // breached its OWN goal before the ticket was handed off --
                // that department's own miss still happened and shouldn't
                // silently vanish just because it's no longer current.
                const historicallyBreached = isPaused && !isCompleted && s.isBreached === true;
                const goalMs: number = s.goalDurationMs || 0;
                // Paused: freeze elapsed at pause time. Completed: freeze at
                // the actual resolution moment. Prefer the backend's
                // actualElapsedMs (real cumulative time THIS department
                // spent) over resolvedAt-minus-Start, which can span time
                // spent in OTHER departments for a ticket that bounced
                // around. See actualElapsedMs's own long comment in
                // jira-pg-api.ts (CF-33040) for why.
                const elapsedMs = isPaused
                  ? (typeof s.actualElapsedMs === 'number' ? s.actualElapsedMs : dueAt.getTime() - (startedAt?.getTime() ?? dueAt.getTime()) + (goalMs - Math.max(0, dueAt.getTime() - (startedAt?.getTime() ?? dueAt.getTime()))))
                  : isCompleted && resolvedAt
                  ? (typeof s.actualElapsedMs === 'number' ? s.actualElapsedMs : resolvedAt.getTime() - (startedAt?.getTime() ?? resolvedAt.getTime()))
                  // Sanity clocks can pause and resume, so "now - start"
                  // overcounts: use time already used + the current run.
                  : s.runningSince
                  ? (Number(s.elapsedBeforeRunMs) || 0) + (slaNow - new Date(s.runningSince).getTime())
                  : slaNow - (startedAt?.getTime() ?? slaNow);
                const pct = goalMs > 0 ? Math.min(100, Math.round((elapsedMs / goalMs) * 100)) : 0;
                const baseName = (s.policyName || 'SLA').replace(/ - (highest|high|medium|low|lowest)$/i, '');
                const slaDept = s.sanityBadge || s.deptName || (issue as any).current_department || null;
                const warnMs = 30 * 60 * 1000;
                const isNotified = s.isNotified === true && (remainingMs <= warnMs);
                const isBreachingSoon = !isPaused && !isCompleted && !isBreached && remainingMs > 0 && remainingMs <= warnMs;
                const showAsBreach = isBreached || resolvedLate || historicallyBreached;
                // Who to attribute a breach to: a resolved entry already has
                // a real resolvedByName from the resolution-event history; a
                // department that breached its own goal before handing the
                // ticket off has no resolution event at all, so fall back to
                // that department's own frozen assignee snapshot
                // (dept_assignees) -- whoever actually held it when its own
                // clock ran out.
                const deptAssigneeKey = Object.keys(deptAssignees).find((k) => k.toLowerCase() === (slaDept || '').toLowerCase());
                const deptAssigneeSnap = deptAssigneeKey ? deptAssignees[deptAssigneeKey] : null;
                const deptAssigneeName = deptAssigneeSnap
                  ? `${deptAssigneeSnap.firstName || deptAssigneeSnap.displayName || ''} ${deptAssigneeSnap.lastName || ''}`.trim() || null
                  : null;
                // Prefer whoever was actually assigned right when this
                // department's own SLA due time passed -- falls back to the
                // handoff-time snapshot only when there's no assignee
                // history to check against at all.
                //
                // Only trust that lookup when dueAt actually falls within
                // this department's own tenure (dueAt >= startedAt) -- a
                // historical (already moved-on) department that was already
                // over its goal by the time it got paused has its dueTime
                // deliberately computed as startedAt + a NEGATIVE remaining
                // budget (see the historicalInstances' dueTime comment in
                // jira-pg-api.ts), landing BEFORE this department even
                // started holding the ticket, sometimes before it was even
                // routed here. Looking up "who was assigned at that earlier
                // moment" then returns whoever held it during a PRIOR
                // department's stint, not this one's real worker. The
                // dept_assignees snapshot is always correct for that case.
                // Confirmed for real: CF-34629 -- QA's and Infra's own
                // frozen assignees are Asma Karim and Ravi Teja respectively,
                // but both historical cards read "Breached by Sadia Shaik"
                // (the ticket's assignee from an earlier, unrelated moment).
                const dueAtWithinTenure = !!startedAt && dueAt.getTime() >= startedAt.getTime();
                const breachEntry = showAsBreach ? breachEntryByDept.get((slaDept || '').trim().toLowerCase()) : undefined;
                const breachedByName = breachEntry
                  ? breachEntry.name
                  : dueAtWithinTenure ? (assigneeNameAsOf(dueAt.getTime()) || deptAssigneeName) : deptAssigneeName;
                // A breached card's Due is when its clock actually ran out.
                const shownDueAt = breachEntry ? breachEntry.at : dueAt;
                return { s, startedAt, dueAt, shownDueAt, resolvedAt, remainingMs, isPaused, isCompleted, resolvedLate, isBreached, historicallyBreached, goalMs, elapsedMs, pct, baseName, slaDept, isNotified, isBreachingSoon, showAsBreach, deptAssigneeName, breachedByName };
              });

              const groups = new Map<string, typeof entries>();
              for (const e of entries) {
                const list = groups.get(e.baseName) || [];
                list.push(e);
                groups.set(e.baseName, list);
              }

              return Array.from(groups.entries()).map(([baseName, group]) => {
                const multi = group.length > 1;
                const groupShowAsBreach = group.some((e) => e.showAsBreach);
                const allCompleted = group.every((e) => e.isCompleted);
                const anyRunning = group.some((e) => !e.isPaused && !e.isCompleted);
                const groupBg = groupShowAsBreach ? 'border-red-300 bg-red-50'
                  : allCompleted ? 'border-emerald-300 bg-emerald-50'
                  : anyRunning ? 'border-gray-200 bg-white'
                  : 'border-amber-300 bg-amber-50';

                return (
                  <div key={baseName} className={`rounded-xl border p-3 ${groupBg}`}>
                    <div className="flex items-center gap-1.5 mb-2">
                      <Clock size={13} className={groupShowAsBreach ? 'text-red-500' : allCompleted ? 'text-emerald-500' : 'text-blue-500'} />
                      <span className="text-[12px] font-semibold text-gray-800">{baseName}</span>
                      {multi && <span className="text-[10px] text-gray-400 font-medium">— {group.length} queues</span>}
                    </div>

                    {group.map((e, i) => {
                      const { s, startedAt, shownDueAt, resolvedAt, remainingMs, isPaused, isCompleted, resolvedLate, isBreached, historicallyBreached, goalMs, elapsedMs, pct, slaDept, isNotified, isBreachingSoon, showAsBreach, breachedByName } = e;
                      return (
                        <div key={s.id} className={i > 0 ? 'pt-3 mt-3 border-t border-gray-200' : ''}>
                          {/* Dept badge + goal + status badges */}
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {slaDept && (
                                <span className="text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-full px-1.5 py-0.5">
                                  {slaDept}
                                </span>
                              )}
                              {goalMs > 0 && (
                                <span className="text-[10px] text-gray-400 font-medium">({fmtGoal(goalMs)})</span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              {isNotified && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-200">
                                  🔔 NOTIFIED
                                </span>
                              )}
                              <span className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full ${
                                isBreached ? 'bg-red-100 text-red-700 border border-red-200 animate-pulse'
                                : resolvedLate ? 'bg-red-100 text-red-700 border border-red-200'
                                : historicallyBreached ? 'bg-red-100 text-red-700 border border-red-200'
                                : isCompleted ? 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                                : isPaused ? 'bg-amber-100 text-amber-700 border border-amber-200'
                                : isBreachingSoon ? 'bg-orange-100 text-orange-700 border border-orange-200 animate-pulse'
                                : 'bg-green-100 text-green-700'
                              }`}>
                                {isBreached ? '⚠ BREACHED' : resolvedLate ? `✓ ${(s.completedLabel || 'Resolved').toUpperCase()} (Breached)` : historicallyBreached ? '⚠ BREACHED HERE' : isCompleted ? `✓ ${(s.completedLabel || 'Resolved').toUpperCase()}` : isPaused ? '⏸ PAUSED' : isBreachingSoon ? '⚠ BREACHING SOON' : '● RUNNING'}
                              </span>
                            </div>
                          </div>

                          {/* Countdown / paused / overdue / resolved time */}
                          <div className={`text-[15px] font-bold tabular-nums mb-1.5 ${showAsBreach ? 'text-red-600' : isCompleted ? 'text-emerald-600' : isPaused ? 'text-amber-600' : isBreachingSoon ? 'text-orange-600' : 'text-gray-900'}`}>
                            {resolvedLate ? `${s.completedLabel || 'Resolved'} late` : isCompleted ? (s.completedLabel || 'Resolved') : isPaused ? (s.pausedReason || 'SLA paused') : isBreached ? fmtOverdue(remainingMs) : (fmtRemaining(remainingMs) || '—')}
                          </div>

                          {/* Progress bar */}
                          {goalMs > 0 && (
                            <div className="w-full h-1.5 rounded-full bg-gray-200 overflow-hidden mb-2">
                              <div
                                className={`h-1.5 rounded-full transition-none ${showAsBreach ? 'bg-red-500' : isCompleted ? 'bg-emerald-500' : isPaused ? 'bg-amber-400' : isBreachingSoon ? 'bg-orange-500' : pct > 80 ? 'bg-amber-400' : 'bg-blue-500'}`}
                                style={{ width: `${Math.min(pct, 100)}%` }}
                              />
                            </div>
                          )}

                          {/* Start time / Due time */}
                          {startedAt && (
                            <div className="grid grid-cols-2 gap-2 mt-1">
                              <div className="bg-gray-50 rounded-lg px-2.5 py-1.5">
                                <p className="text-[9.5px] font-bold text-gray-400 uppercase tracking-wide mb-0.5">Start</p>
                                <p className="text-[11px] font-semibold text-gray-700">{fmtTime(startedAt)}</p>
                              </div>
                              <div className={`rounded-lg px-2.5 py-1.5 ${showAsBreach ? 'bg-red-100' : 'bg-gray-50'}`}>
                                <p className="text-[9.5px] font-bold text-gray-400 uppercase tracking-wide mb-0.5">Due</p>
                                <p className={`text-[11px] font-semibold ${showAsBreach ? 'text-red-600' : 'text-gray-700'}`}>{fmtTime(shownDueAt)}</p>
                              </div>
                            </div>
                          )}

                          {/* How long it actually took, in plain words */}
                          {isCompleted && resolvedAt && startedAt && (
                            <p className={`text-[10.5px] mt-1.5 ${resolvedLate ? 'text-red-500' : 'text-emerald-600'}`}>
                              {s.completedLabel || 'Resolved'} in <span className="font-semibold">{fmtDuration(elapsedMs)}</span>
                              {s.acknowledgedBy && <> by <span className="font-semibold">{s.acknowledgedBy}</span></>}
                              {goalMs > 0 && !resolvedLate && ' — within the SLA goal'}
                              {resolvedLate && ' — past the SLA goal'}
                            </p>
                          )}

                          {/* Same real-elapsed-time number as "Resolved in Xh
                              Ym" above, for a department the ticket has since
                              moved on from -- the "Dev took 2h, Migration
                              took 1h" breakdown. */}
                          {isPaused && !isCompleted && (s.sanity || s.pausedReason) && typeof s.actualElapsedMs === 'number' && (
                            <p className={`text-[10.5px] mt-1.5 ${historicallyBreached ? 'text-red-500' : 'text-amber-700'}`}>
                              Used <span className="font-semibold">{fmtDuration(s.actualElapsedMs)}</span> of {fmtGoal(goalMs)} so far — continues from here when it resumes
                            </p>
                          )}
                          {isPaused && !isCompleted && !s.sanity && !s.pausedReason && typeof s.actualElapsedMs === 'number' && (
                            <p className={`text-[10.5px] mt-1.5 ${historicallyBreached ? 'text-red-500' : 'text-amber-700'}`}>
                              Spent <span className="font-semibold">{fmtDuration(s.actualElapsedMs)}</span> here before moving on
                              {historicallyBreached && goalMs > 0 && ' — past this queue’s own SLA goal'}
                            </p>
                          )}

                          {/* How much of that time the status was actually
                              "In Progress" -- a department can hold a ticket
                              without anyone actively working it (e.g.
                              waiting on the customer), so this is a smaller,
                              separate number from the elapsed time above. */}
                          {typeof s.inProgressElapsedMs === 'number' && (isCompleted || (isPaused && typeof s.actualElapsedMs === 'number')) && (
                            <p className="text-[10px] mt-1 text-gray-400">
                              Actively worked (In Progress): <span className="font-semibold text-gray-600">{fmtDuration(s.inProgressElapsedMs)}</span>
                            </p>
                          )}

                          {/* Who to credit/blame: a breached card names whoever
                              actually held the ticket when THIS department's
                              own SLA clock ran out (breachedByName, read
                              straight from the "SLA breached — Dept (Name)"
                              History entry) -- not whoever happened to click
                              Resolve, which can be a completely different
                              person who only picked it up afterward. Confirmed
                              for real: CF-34499's Migration card showed
                              "Resolved by Habeebunnisa Begum" even though she
                              only resolved it -- the breach itself happened
                              earlier, under a different assignee. Only a
                              clean, on-time resolution still credits whoever
                              resolved it, since there's no breach to attribute. */}
                          {isCompleted && Array.isArray(s.history) && s.history.length > 0 && (
                            s.history.length === 1 ? (
                              <p className="text-[10.5px] text-gray-400 mt-2">
                                {showAsBreach && breachedByName ? (
                                  <>Breached by <span className="font-semibold text-red-500">{breachedByName}</span></>
                                ) : showAsBreach && String(slaDept || '').trim().toLowerCase() === 'any queue' ? (
                                  // The ticket-wide Overall clock is never any
                                  // one person's fault (see slaInstanceMatchesDept's
                                  // own reasoning) -- but with no breachedByName to
                                  // show instead, this fell through to "Resolved by
                                  // <name>" styled in red, which reads exactly like
                                  // a blame attribution even though it's only
                                  // naming who clicked Resolve. Confirmed for real:
                                  // read as "Ganesh K breached this" on CF-35988/
                                  // CF-35991 even after explaining otherwise.
                                  <>Resolved late — not attributed to any one person</>
                                ) : (
                                  <>Resolved by <span className={`font-semibold ${s.history[0].wasBreached ? 'text-red-500' : 'text-gray-600'}`}>{s.history[0].resolvedByName}</span></>
                                )}
                              </p>
                            ) : (
                              <div className="mt-2 pt-2 border-t border-gray-100">
                                <p className="text-[9.5px] font-bold text-gray-400 uppercase tracking-wide mb-1">Resolution history</p>
                                <div className="space-y-1">
                                  {s.history.map((h: any, hi: number) => (
                                    <p key={hi} className="text-[10.5px] text-gray-500 flex items-center gap-1.5">
                                      <span className={`font-semibold ${h.wasBreached ? 'text-red-500' : 'text-emerald-600'}`}>{h.resolvedByName}</span>
                                      <span className="text-gray-300">·</span>
                                      <span>{fmtTime(new Date(h.resolvedAt))}</span>
                                      <span className={`ml-auto text-[9.5px] font-bold px-1.5 py-0.5 rounded-full ${h.wasBreached ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-600'}`}>
                                        {h.wasBreached ? 'Late' : 'On time'}
                                      </span>
                                    </p>
                                  ))}
                                </div>
                              </div>
                            )
                          )}

                          {/* Who held it when a historical (passed-through)
                              department's own goal ran out -- the breach
                              attribution the resolution-history block above
                              can't provide, since this department never
                              resolved the ticket. */}
                          {historicallyBreached && (
                            <p className="text-[10.5px] text-red-500 mt-2">
                              {breachedByName
                                ? <>Breached by <span className="font-semibold">{breachedByName}</span></>
                                : 'No one was assigned at the time of breach'}
                            </p>
                          )}

                          {/* Admin override: a breach can be waived */}
                          {user?.role === 'admin' && (s.waived ? (
                            <div className="mt-2 pt-2 border-t border-gray-100 flex items-start justify-between gap-2">
                              <p className="text-[10.5px] text-emerald-600">
                                ✓ Breach waived by <span className="font-semibold">{s.waivedByName}</span>
                                {s.waivedReason && <span className="text-gray-400"> — {s.waivedReason}</span>}
                              </p>
                              <button
                                onClick={() => handleSlaWaiver(s.policyId, false)}
                                disabled={slaWaiverBusyId === s.policyId}
                                className="text-[10px] font-semibold text-gray-400 hover:text-red-500 flex-shrink-0 disabled:opacity-50"
                              >
                                {slaWaiverBusyId === s.policyId ? 'Removing…' : 'Remove waiver'}
                              </button>
                            </div>
                          ) : resolvedLate && (
                            <div className="mt-2 pt-2 border-t border-gray-100">
                              <button
                                onClick={() => handleSlaWaiver(s.policyId, true)}
                                disabled={slaWaiverBusyId === s.policyId}
                                className="text-[10.5px] font-semibold text-gray-400 hover:text-emerald-600 disabled:opacity-50"
                              >
                                {slaWaiverBusyId === s.policyId ? 'Waiving…' : 'Waive this breach'}
                              </button>
                            </div>
                          ))}
                          {user?.role === 'admin' && renderWaiverConfirm(s.policyId)}
                        </div>
                      );
                    })}
                  </div>
                );
              });
            })()}

          </div>
        )}
      </div>
    </>
  );
}

/* ===== Department Field ===== */
function DepartmentField({ issueKey, currentDepartment, spaceKey, spaceId, currentBoardKey, canEdit = true, onChanged, onDeptChangeBlocked, onRequestDeptChange }: {
  issueKey: string;
  currentDepartment: string | null;
  spaceKey: string;
  spaceId?: string;
  currentBoardKey?: string;
  canEdit?: boolean;
  onChanged: () => void;
  onDeptChangeBlocked?: () => void;
  onRequestDeptChange?: (dept: { name: string; boardKey: string }, execute: () => void) => void;
}) {
  const router = useRouter();
  const [deptOptions, setDeptOptions] = React.useState<{ name: string; boardKey: string }[]>([]);
  // A ticket that already has a department is itself proof this board uses
  // department routing — show it immediately instead of waiting on the
  // separate custom-fields/rr-config fetch below to confirm that. Previously
  // this always started at null (hides the field) regardless of the ticket's
  // own data, so any slowness or failure in that other fetch — unrelated to
  // whether the field should show at all — left Department invisible on
  // every queue, not just Migration, until the fetch happened to resolve.
  const [spaceAssigned, setSpaceAssigned] = React.useState<boolean | null>(currentDepartment ? true : null);
  const [showDrop, setShowDrop] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [optimisticDept, setOptimisticDept] = React.useState<string | null>(null);
  const [deptToast, setDeptToast] = React.useState<{ dept: string; board: string; newKey: string; assignee: string; queueUrl?: string; fromDept?: string; fromSpaceKey?: string } | null>(null);
  const [pendingDept, setPendingDept] = React.useState<{ name: string; boardKey: string } | null>(null);
  // Surfaces WHY a transfer failed (e.g. someone else's queue already moved
  // it, or a network hiccup) -- previously the request just silently
  // reverted the optimistic update with no explanation, which read as the
  // department change "randomly not working."
  const [deptError, setDeptError] = React.useState<string | null>(null);

  // When parent updates currentDepartment, clear the optimistic value
  React.useEffect(() => { setOptimisticDept(null); }, [currentDepartment]);

  const displayDept = optimisticDept ?? currentDepartment;

  const getToken = () => typeof window !== 'undefined' ? localStorage.getItem('jira_token') || '' : '';

  React.useEffect(() => {
    if (!spaceKey) return;
    const headers = { Authorization: `Bearer ${getToken()}` };

    Promise.allSettled([
      fetch(`/api/spaces/${spaceKey}/rr-config`, { headers }).then(r => r.ok ? r.json() : null),
      // Was a raw fetch() to the exact same /api/custom-fields endpoint the
      // rest of this page already loads via api.getCustomFields() (see the
      // effect above) -- a bare fetch() bypasses the ApiClient's in-flight
      // request coalescing (src/lib/api.ts), so this fired as a genuinely
      // separate network round trip + backend query on every single ticket
      // open instead of reusing the other call's in-flight/cached result.
      api.getCustomFields().catch(() => null),
    ]).then(([rrRes, cfRes]) => {
      const combined: { name: string; boardKey: string }[] = [];
      let allDeptFieldsCount = 0;

      // 1. From Department Routing custom fields (options encoded as "DeptName|boardKey|emp1,emp2")
      if (cfRes.status === 'fulfilled' && cfRes.value) {
        const fields: any[] = cfRes.value?.fields || cfRes.value || [];
        const allDeptFields = fields.filter((f: any) =>
          f.fieldType === 'department-routing' || f.type === 'Department Routing'
        );
        allDeptFieldsCount = allDeptFields.length;
        const deptFields = allDeptFields.filter((f: any) => {
          // Only show if this space is assigned to the field (Manage boards checkbox)
          if (spaceId) {
            const assignedIds: string[] = Array.isArray(f.spaceIds) ? f.spaceIds : [];
            if (assignedIds.length > 0 && !assignedIds.includes(spaceId)) return false;
          }
          return true;
        });
        // If a dept-routing field exists but this space is not assigned, mark as not assigned.
        // BUT never flip an already-confirmed true back to false -- a ticket that
        // already carries a real current_department (see the initial useState
        // above) is itself proof this board uses department routing, even when
        // this particular space isn't in some *other* department-routing custom
        // field's configured spaceIds list. Confirmed for real: this exact
        // override was hiding the Department row on CF-29926 (IT Administration
        // space) a few seconds after it correctly rendered on mount -- the field
        // flashed in from the initial state, then this effect resolved and
        // hid it again, even though the ticket's own current_department was
        // genuinely 'Dev'.
        if (allDeptFields.length > 0) {
          setSpaceAssigned(prev => prev === true ? true : deptFields.length > 0);
        }
        for (const field of deptFields) {
          for (const opt of (field.options || [])) {
            const parts = String(opt).split('|');
            const deptName = parts[0]?.trim();
            const boardKey = parts[1]?.trim() || '';
            if (deptName && !combined.find(x => x.name.toUpperCase() === deptName.toUpperCase())) {
              combined.push({ name: deptName, boardKey });
            }
          }
        }
      }

      // Covers both "no department-routing custom field exists anywhere" and
      // "the custom-fields fetch itself failed" — either way we still know
      // the answer from the ticket's own data: if it already has a
      // department, this board obviously uses department routing.
      if (allDeptFieldsCount === 0) {
        setSpaceAssigned(prev => prev === true ? true : Boolean(currentDepartment));
      }

      // 2. From RR config — add any missing depts, and clear boardKey for existing ones
      // so single-board setups don't accidentally hide all routing targets
      if (rrRes.status === 'fulfilled' && rrRes.value) {
        const sorted = [...(rrRes.value?.config?.departments || [])].sort((a: any, b: any) => a.order - b.order);
        for (const d of sorted) {
          const existing = combined.find(x => x.name.toUpperCase() === d.name.toUpperCase());
          if (existing) {
            existing.boardKey = ''; // RR config wins — don't filter out by board
          } else {
            combined.push({ name: d.name, boardKey: '' });
          }
        }
      }

      setDeptOptions(combined);
    });
  }, [spaceKey]);

  const changeDept = async (dept: { name: string; boardKey: string }) => {
    if (dept.name.toUpperCase() === (currentDepartment || '').toUpperCase()) { return; }
    setSaving(true);
    setShowDrop(false);
    setDeptError(null);
    const prevDept = optimisticDept ?? currentDepartment;
    setOptimisticDept(dept.name);
    // Used to also fire onSetWaitingStatus (a real status-change call) "alongside"
    // this PATCH, on the theory that the transfer endpoint doesn't depend on the
    // status already being set. True, but that status is a "Waiting for X" queue
    // status, and setting one of those server-side triggers its OWN complete
    // department handoff (performDeptHandoff) -- pausing/starting dept_sla_log
    // for both depts exactly like this PATCH's own /department handler already
    // does. Racing the two meant this dept's SLA clock got paused-and-resumed
    // TWICE for one transfer, and since pausing re-reads and re-adds the
    // elapsed-since-start delta each time, the second call re-added nearly the
    // whole first stint's duration on top of itself -- a ticket that had
    // genuinely spent ~14h in Dev came out logged with ~28h, well past its SLA
    // goal when it never actually was. This PATCH alone already does the
    // complete, correct handoff (see the department-change route below), so
    // the separate status call was never needed for the transfer to work.
    try {
      const res = await fetch(`/api/issues/${issueKey}/department`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        // (`issue` and `firstBoard` used to be referenced here too, but
        // neither exists in this component -- a move from a ticket with no
        // current department threw before the request was even sent.)
        body: JSON.stringify({ department: dept.name, fromDept: currentDepartment || '' }),
      });
      if (res.ok) {
        const data = await res.json();
        const fromDeptVal = currentDepartment || '';
        setDeptToast({
          dept: dept.name,
          board: data.sameBoard ? (data.boardKey || spaceKey) : (data.targetBoardKey || dept.name),
          newKey: data.sameBoard ? '' : (data.newKey || ''),
          assignee: data.sameBoard
            ? (data.assigneeName ? `${data.assigneeName} (Round Robin)` : 'Unassigned — waiting for agent')
            : (data.assignee?.name || ''),
          queueUrl: '',
          fromDept: fromDeptVal,
          fromSpaceKey: spaceKey,
        });
        // Do NOT call onChanged() here — that would reload the issue with the new dept
        // and make the sidebar jump to Dev while the popup is still showing.
        // Navigation on OK click handles the transition.
      } else {
        setOptimisticDept(prevDept);
        let message = 'Could not change department — please try again.';
        try {
          const data = await res.json();
          if (data?.error) message = data.error;
        } catch { /* non-JSON error body */ }
        setDeptError(message);
      }
    } catch {
      setOptimisticDept(prevDept);
      setDeptError('Network error — could not reach the server. Please try again.');
    }
    setSaving(false);
  };

  React.useEffect(() => {
    if (!deptError) return;
    const t = setTimeout(() => setDeptError(null), 6000);
    return () => clearTimeout(t);
  }, [deptError]);

  // Wait until we know assignment status (null = still loading)
  if (spaceAssigned !== true) return null;

  return (
    <div
      className="flex items-start gap-2 py-1.5 px-1.5 -mx-1.5 border-b border-gray-100 last:border-0 group relative rounded-md"
      style={displayDept ? { backgroundColor: getDeptColor(displayDept) + '0c', borderLeft: `2px solid ${getDeptColor(displayDept)}` } : undefined}
    >
      <div className="w-[90px] flex-shrink-0 pt-1.5">
        <span className="text-[11.5px] text-gray-400 leading-none">Department</span>
      </div>
      <div className="flex-1 min-w-0 relative">
        {showDrop && <div className="fixed inset-0 z-40" onClick={() => setShowDrop(false)} />}

        <button
          onClick={() => !saving && canEdit && setShowDrop(s => !s)}
          disabled={!canEdit}
          title={canEdit ? undefined : currentDepartment
            // Locked because a department is already set: point to the real way to move it.
            ? "To move this ticket, change Status to 'Routed to <team>'."
            : 'This ticket has moved to another queue — only that queue can change its department'}
          className={`flex items-center gap-1.5 rounded-md px-1.5 py-1 -ml-1.5 transition-colors w-full text-left ${canEdit ? 'hover:bg-gray-50' : 'cursor-not-allowed opacity-70'}`}
        >
          {displayDept ? (
            <span
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
              style={{ backgroundColor: getDeptColor(displayDept) + '15', color: getDeptColor(displayDept), borderColor: getDeptColor(displayDept) + '40' }}
            >
              <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: getDeptColor(displayDept) }} />
              {displayDept}
            </span>
          ) : (
            <span className="text-[13px] text-gray-400">None</span>
          )}
          <ChevronDown size={10} className="text-gray-300 ml-auto flex-shrink-0" />
        </button>

        {/* Department change error -- shown inline instead of failing silently */}
        {deptError && (
          <div className="mt-1.5 flex items-start gap-1.5 bg-red-50 border border-red-200 rounded-md px-2 py-1.5">
            <AlertTriangle size={12} className="text-red-500 flex-shrink-0 mt-0.5" />
            <span className="text-[11px] text-red-700 leading-snug flex-1">{deptError}</span>
            <button onClick={() => setDeptError(null)} className="text-red-400 hover:text-red-600 flex-shrink-0">
              <X size={12} />
            </button>
          </div>
        )}

        {/* Department change success popup */}
        {deptToast && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40">
            <div className="bg-white rounded-2xl shadow-2xl w-[400px] overflow-hidden">
              <div className="h-1 bg-gradient-to-r from-green-400 to-emerald-500" />
              <div className="px-6 py-5">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-9 h-9 rounded-full bg-green-100 flex items-center justify-center flex-shrink-0">
                    <Check size={18} className="text-green-600" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-gray-900">Successfully Moved to {deptToast.dept}</h3>
                </div>
                <div className="space-y-2 pl-12">
                  <div className="flex items-center gap-2 text-[13px] text-gray-600">
                    <span className="w-24 text-gray-400 flex-shrink-0">Department</span>
                    <span className="font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">{deptToast.dept}</span>
                  </div>
                  {deptToast.assignee && (
                    <div className="flex items-center gap-2 text-[13px] text-gray-600">
                      <span className="w-24 text-gray-400 flex-shrink-0">Assigned to</span>
                      <span className="font-semibold text-gray-800">{deptToast.assignee}</span>
                    </div>
                  )}
                </div>
                <div className="flex justify-end mt-5">
                  <button
                    onClick={() => {
                      const sk = deptToast?.fromSpaceKey;
                      const fd = deptToast?.fromDept;
                      setDeptToast(null);
                      if (sk && fd) {
                        router.push(`/spaces/${sk}?queue=dept_all&dept=${encodeURIComponent(fd)}`);
                      } else {
                        router.back();
                      }
                    }}
                    className="px-5 py-1.5 text-[13px] font-semibold bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors"
                  >
                    OK
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Department change confirmation popup */}
        {pendingDept && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40">
            <div className="bg-white rounded-2xl shadow-2xl w-[380px] overflow-hidden">
              <div className="h-1 bg-gradient-to-r from-amber-400 to-orange-500" />
              <div className="px-6 py-5">
                <h3 className="text-[15px] font-semibold text-gray-900 mb-1">Change Department?</h3>
                <p className="text-[13px] text-gray-600 mt-2 leading-relaxed">
                  Are you sure you want to change the department to <span className="font-semibold text-blue-700">{pendingDept.name}</span>?
                </p>
                <div className="flex items-center justify-end gap-2 mt-5">
                  <button
                    onClick={() => setPendingDept(null)}
                    className="px-4 py-1.5 text-[13px] text-gray-600 hover:text-gray-800 rounded-lg hover:bg-gray-100 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => { const d = pendingDept; setPendingDept(null); changeDept(d); }}
                    className="px-4 py-1.5 text-[13px] font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                  >
                    Yes, Change Department
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {showDrop && (
          <div className="absolute top-full left-0 z-50 bg-white border border-gray-200 rounded-xl shadow-lg w-64 py-1 mt-1">
            <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-b border-gray-100">
              Change Department
            </div>
            {deptOptions.length === 0 ? (
              <div className="px-3 py-3 text-[12px] text-gray-400 text-center">
                No departments configured.<br />
                <span className="text-[11px]">Add in Settings → Fields (Department Routing)</span>
              </div>
            ) : (
              deptOptions
                // Hide the department the ticket is currently in
                .filter(d => d.name.toUpperCase() !== (displayDept || '').toUpperCase())
                .map(d => {
                const isActive = d.name.toUpperCase() === (displayDept || '').toUpperCase();
                return (
                  <button
                    key={d.name}
                    onClick={() => {
                    setShowDrop(false);
                    if (onRequestDeptChange) {
                      onRequestDeptChange(d, () => changeDept(d));
                    } else {
                      setPendingDept(d);
                    }
                  }}
                    className={`w-full text-left px-3 py-2.5 text-[12.5px] hover:bg-gray-50 flex items-center gap-2 ${isActive ? 'text-blue-600 font-medium bg-blue-50/40' : 'text-gray-700'}`}
                  >
                    {isActive
                      ? <Check size={11} className="text-blue-600 flex-shrink-0" />
                      : <span className="w-[11px] flex-shrink-0" />}
                    <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: getDeptColor(d.name) }} />
                    <span className="flex-1">{d.name}</span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ===== Sub-components ===== */

function PropRow({ label, children, pinned, onPin, required }: { label: string; children: React.ReactNode; pinned?: boolean; onPin?: () => void; required?: boolean }) {
  return (
    <div data-prop-label={label} className={`grid grid-cols-[100px_1fr] items-center min-h-[32px] py-1 border-b border-gray-100 last:border-0 group relative ${pinned ? 'bg-blue-50/40' : ''}`}>
      <div className="flex items-center gap-1 self-start pt-[7px]">
        <span className="text-[12px] font-medium text-[#6B778C] leading-none">
          {label}
          {required && <span className="text-red-500 ml-0.5" title="Required to resolve this ticket">*</span>}
        </span>
        {onPin && (
          <button
            onClick={onPin}
            title={pinned ? 'Unpin' : 'Pin field'}
            aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
            className={`flex-shrink-0 transition-all ${pinned ? 'text-blue-500' : 'opacity-0 group-hover:opacity-100 text-gray-300 hover:text-gray-500'}`}
          >
            <Pin size={12} />
          </button>
        )}
      </div>
      <div data-prop-value className="min-w-0">{children}</div>
    </div>
  );
}

function TicketTypeDropdown({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = options.find(o => o.value === value);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`w-full flex items-center gap-2 px-2 py-1 rounded text-[13px] hover:bg-white transition-colors focus:outline-none -ml-1.5
          ${open ? 'bg-white ring-1 ring-blue-400' : ''}`}
      >
        <IssueTypeIcon type={value} size={15} />
        <span className="flex-1 text-left text-gray-700">{current?.label || TYPE_META[value?.toLowerCase()]?.label || value || <span className="text-gray-400">None</span>}</span>
        <ChevronDown size={11} className="text-gray-400 flex-shrink-0" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-full mt-1 bg-white rounded-md shadow-lg border border-gray-200 py-1 z-50 overflow-hidden">
          {options.map(o => (
            <button
              key={o.value}
              type="button"
              onClick={() => { onChange(o.value); setOpen(false); }}
              className={`w-full flex items-center gap-2 px-3 py-2 text-[13px] hover:bg-gray-50 transition-colors ${value === o.value ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700'}`}
            >
              <IssueTypeIcon type={o.value} size={15} />
              {o.label}
              {value === o.value && <Check size={13} className="ml-auto text-indigo-600" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Dropdown({ children, onClose, width = 'w-52', align = 'left-0' }: { children: React.ReactNode; onClose: () => void; width?: string; align?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    // Calculate position from parent button using fixed coords to escape overflow containers
    const parent = anchorRef.current?.parentElement;
    if (parent) {
      const rect = parent.getBoundingClientRect();
      // Tailwind width classes actually used for this component's `width`
      // prop -- needed as real pixel values below since a class name alone
      // can't be measured before the panel has actually rendered anywhere.
      const WIDTH_PX: Record<string, number> = { 'w-44': 176, 'w-52': 208, 'w-56': 224, 'w-60': 240, 'w-72': 288 };
      const widthPx = WIDTH_PX[width] ?? 288;
      const isRight = align === 'right-0';
      let left = isRight ? rect.right - widthPx : rect.left;
      // Clamp to the viewport. A left-aligned panel expands rightward from
      // the trigger's own left edge with no bound -- fine for a trigger with
      // room to its right, but the Assignee/Reporter properties sit in a
      // narrow right-hand sidebar where the trigger itself is already close
      // to the right edge, so a 288px-wide panel ran off the visible area
      // entirely instead of just shifting left to stay on-screen.
      const margin = 8;
      left = Math.min(left, window.innerWidth - widthPx - margin);
      left = Math.max(left, margin);
      setPos({
        top: rect.bottom + 4,
        left,
      });
    }
  }, [align, width]);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) &&
          anchorRef.current && !anchorRef.current.parentElement?.contains(e.target as Node)) {
        onClose();
      }
    };
    // Escape closes; any page scroll (outside the panel's own list) closes too,
    // since the panel is position:fixed and would otherwise drift off its trigger.
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const openedAt = Date.now();
    const handleScroll = (e: Event) => {
      if (Date.now() - openedAt < 250) return; // ignore autofocus-induced scroll on open
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [onClose]);

  if (!pos) return <div ref={anchorRef} />;

  return (
    <>
      <div ref={anchorRef} />
      <div ref={ref}
        className={`fixed ${width} bg-white rounded-xl shadow-xl border border-gray-200 py-1.5 z-[9999] max-h-72 overflow-y-auto`}
        style={{ top: pos.top, left: pos.left }}>
        {children}
      </div>
    </>
  );
}
