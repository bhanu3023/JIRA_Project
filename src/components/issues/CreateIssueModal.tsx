'use client';

import { useState, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store';
import { WorkflowStatus, SpaceMember } from '@/types';
import { X, ChevronDown, Info, AlertCircle, Search, Check, BookOpen } from 'lucide-react';
import { getInitials, cn } from '@/lib/utils';
import IssueTypeIcon from '@/components/ui/IssueTypeIcon';
import SpaceIcon from '@/components/ui/SpaceIcon';
import { api } from '@/lib/api';
import PriorityDropdown from '@/components/ui/PriorityDropdown';
import DeptDropdown from '@/components/ui/DeptDropdown';
import RichTextEditor, { linkifyPlainUrls } from '@/components/ui/RichTextEditor';
import { MIGRATION_DESCRIPTION_TEMPLATE_HTML } from '@/lib/migration-description-template';

interface Props {
  spaceKey: string;
  statuses: WorkflowStatus[];
  members: SpaceMember[];
  initialDept?: string;
  onClose: () => void;
  onCreated: (issue?: any) => void;
}

// Fallback status list for a queue that's configured but has no queueStatuses
// of its own — shows this minimal set instead of the space's entire unscoped
// list, matching the same default used on the issue detail page's status
// dropdown for the same situation.
const DEFAULT_QUEUE_STATUSES: WorkflowStatus[] = [
  { id: 'qst_default_open', name: 'Open', category: 'todo', color: '#6366F1' } as WorkflowStatus,
  { id: 'qst_default_inprogress', name: 'In Progress', category: 'in_progress', color: '#3B82F6' } as WorkflowStatus,
  { id: 'qst_default_resolved', name: 'Resolved', category: 'done', color: '#10B981' } as WorkflowStatus,
];

// Migration-queue tickets follow a standard investigation writeup. Three
// earlier attempts at this all put the section headings AND the answer
// area inside the SAME single contentEditable region as sibling nodes
// (plain paragraphs, then a bordered <div>, then the same div with
// placeholder text) -- every one of them let Backspace merge an answer
// block into the heading paragraph right before it, since that's just how
// browsers resolve "delete backward past the start of this block" for any
// two adjacent block-level siblings, regardless of tag or styling. Fixing
// the merge behavior itself (short of a bespoke keydown interceptor added
// to the shared RichTextEditor -- disproportionate for a component used
// everywhere else in the app too) isn't reliable.
//
// Structural fix: give each section its OWN independent RichTextEditor
// instance, with the heading rendered as plain React text OUTSIDE any
// contentEditable region at all. A heading that was never editable can't
// be edited or merged into by anything happening in a sibling editor --
// there's no shared DOM tree for a browser merge behavior to act on. Each
// section is the exact same rich editor the main Description uses (bold,
// headers, lists, pasted images, links -- everything), and its placeholder
// is the editor's own native one (a safe, already-proven mechanism, since
// there's nothing before a lone top-level empty editor to merge into).
// All eight are concatenated into one HTML string for the single
// `description` field on submit -- no new database columns.
const MIGRATION_SECTION_LABELS = [
  'Issue Reported',
  'Error Description',
  'Screenshots',
  'Source and Destination Comparison and Findings',
  'Metabase Results',
  'Grafana Results',
  'Workspace Ids',
  'Server Url',
];

// Combination / Product Type / Project Manager are data-migration concepts
// (a source/destination combo, which PM owns the migration) that only make
// sense on the Migration/Dev support board — they were never meant to be
// mandatory on every space in the app. IT Administration is a plain service
// desk space with no migration concept at all, so these fields (and their
// "required" validation) don't apply there. SAT_Board (key "SB") is the same
// kind of non-migration board, so it gets the same exemption. IT Support
// (key "ITS") is the same again, by explicit request.
const NON_MIGRATION_SPACE_KEYS = new Set(['IA', 'SB', 'ITS']);

// IT Administration has no department/queue concept at all -- confirmed for
// real (IA-25, twice: once via the cross-space initialDept leak fixed above,
// and again via a ticket created while already scoped to IA with an
// initialDept carried in from a queue URL, which never goes through that
// space-switch handler at all since selectedSpaceKey never changes). Any
// custom_queues row that exists for this space (e.g. auto-recreated by
// seed-queues.mjs off a stray current_department value) must never surface
// as a selectable Queue here, or the same leak reproduces indefinitely.
// SAT_Board (key "SB") has the exact same problem -- one stray ticket
// (CF-34661) somehow got current_department='Infra', which left
// custom_queues.SB holding exactly one queue ("Infra"). The "auto-select
// the only queue option" convenience below (queueOptions.length === 1) then
// silently forced Queue=Infra onto every NEW SAT_Board ticket too, so the
// leak was actively spreading, not just a single leftover row -- confirmed
// for real: that custom_queues row kept getting recreated by seed-queues.mjs
// on every single deploy even after being deleted directly in the database,
// because the underlying stray ticket data writing it back never stopped.
const NO_DEPARTMENT_SPACE_KEYS = new Set(['IA', 'SB']);

// Ticket Category is required on every board except IT Administration (IA)
// and SAT_Board (SB), where it stays optional.
const OPTIONAL_TICKET_CATEGORY_SPACE_KEYS = new Set(['IA', 'SB']);

// Ticket Category options live in src/lib/ticket-categories.ts (shared with
// the server's Sanity SLA check); re-exported here for existing imports.
import { TICKET_CATEGORIES } from '@/lib/ticket-categories';
export { TICKET_CATEGORIES };

// Only shown/required for the Infra department -- distinguishes what kind of
// Infra work a ticket actually needs (DB access vs. a server rebuild vs. a
// Grafana/Metabase change, etc.), which nothing else on the form captures.
export const INFRA_ISSUE_TYPES = [
  'DB Access',
  'Server Creation',
  'Server Decommission',
  'Server Utilization Control',
  'Grafana',
  'Migrate Agent Deployment in Content, Message, Email',
  'Prod Deployment',
  'Non-Prod Deployment',
  'Reporting Container Deployment',
  'Restarting the Tomcats',
  'Priority Tomcat Creation for Content, Message, Email Combinations',
  'Collection Creation in DB',
  'Index Adding',
  'Permission Cache Removing',
  'Metabase Update',
  'Troubleshooting UI Login',
  'Troubleshooting DB Connection',
  'Troubleshooting Jobs Stuck Issue',
  'Troubleshooting',
  'Agent Deployment',
  'Bitbucket Repo Access',
  'Test Account Creation',
  'Migration Reports',
];

const WORK_TYPES = [
  { value: 'task',            label: 'Task' },
  { value: 'bug',             label: 'Bug' },
  { value: 'subtask',         label: 'Sub-task' },
  { value: 'service_request', label: 'Service Request' },
];

// Pre-Sales-Team's own work types, replacing the normal list above --
// by explicit request, this one queue's tickets are sales activities
// (a demo, a POC, a security assessment, ...), not engineering work, so
// the generic Task/Bug/Sub-task/Service Request set doesn't fit. Every
// other queue keeps the normal WORK_TYPES list unchanged.
// Older tickets may still carry security_assessment / technical_assistance;
// those are no longer offered here but still display (see TYPE_META).
const PRESALES_TEAM_WORK_TYPES = [
  { value: 'demo',                            label: 'Demo' },
  { value: 'technical_discussion',            label: 'Technical Discussions' },
  { value: 'poc',                             label: 'POC' },
  { value: 'security_assessment_enterprise',  label: 'Security Assessment (Enterprise)' },
  { value: 'security_assessment_smb',         label: 'Security Assessment (SMB)' },
  { value: 'rfp_rfq',                         label: 'RFP / RFQ' },
  { value: 'feasibility_check',               label: 'Feasibility Check (New Combination / Existing Code Changes)' },
  { value: 'internal_presales_request',       label: 'Internal Presales Requests' },
];

const COMBINATION_OPTIONS = [
  'Box - OneDrive', 'Box - SharePoint', 'Box - MyDrive', 'Box - ShareDrive',
  'Box - Dropbox', 'Box - Box', 'Box - Cirtix', 'Box - Amazon S3',
  'Confluence - SharePoint',
  'Dropbox - OneDrive', 'Dropbox - SharePoint', 'Dropbox - MyDrive',
  'Dropbox - ShareDrive', 'Dropbox - Azure', 'Dropbox - Box', 'Dropbox - Egnyte',
  'MyDrive - OneDrive', 'MyDrive - SharePoint', 'MyDrive - Dropbox',
  'MyDrive - Egnyte', 'MyDrive - Box', 'My Drive - My Drive', 'MyDrive - MyDrive',
  'ShareDrive - ShareDrive', 'ShareDrive - SharePoint', 'ShareDrive - Egnyte',
  'ShareDrive - OneDrive', 'ShareDrive - Amazon S3',
  'Cirtix - OneDrive', 'Cirtix - SharePoint', 'Cirtix - MyDrive',
  'Cirtix - SharedDrive', 'Cirtix - Cirtix',
  'Egnyte - OneDrive', 'Egnyte - SharePoint', 'Egnyte - MyDrive',
  'Egnyte - Shared Drive', 'Egnyte - Azure', 'Egnyte - Dropbox',
  'SharePoint - ShareDrive', 'SharePoint - MyDrive', 'SharePoint - SharePoint',
  'SharePoint - Amazon S3', 'SharePoint - Azure', 'SharePoint - Egnyte',
  'NFS - OneDrive', 'NFS - SharePoint', 'NFS - MyDrive', 'NFS - SharedDrive', 'NFS - Blob',
  'OneDrive - Amazon S3', 'OneDrive - OneDrive', 'OneDrive - MyDrive',
  'Sharefile - Amazon S3', 'Sharefile - Azure', 'Sharefile - OneDrive', 'Sharefile - SharePoint',
  'Sharedrive - Azure',
  'Amazon S3 - SharePoint',
  'Amazon Workdocs - NFS',
  'Slack - Slack', 'Slack - Teams', 'Slack - Chat',
  'Chat - Chat', 'Chat - Teams', 'Chat - Slack',
  'Teams - Teams', 'Teams - Chat', 'Teams - Slack',
  'Meta - Chat', 'Meta - Teams', 'Meta - Viva',
  'Gmail - Gmail', 'Gmail - Outlook',
  'Outlook - Outlook', 'Outlook - Gmail',
  'Other',
];

// Searchable multi-select dropdown
function MultiSelectDropdown({ value, onChange, options, placeholder }: { value: string[]; onChange: (v: string[]) => void; options: string[]; placeholder: string }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const filtered = options.filter(o =>
    o.toLowerCase().includes(search.toLowerCase())
  );

  const toggle = (opt: string) => {
    if (value.includes(opt)) onChange(value.filter(v => v !== opt));
    else onChange([...value, opt]);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full min-h-[36px] flex items-center justify-between px-3 py-1.5 bg-white border border-gray-300 rounded text-[13px] hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors"
      >
        <span className="flex flex-wrap gap-1 flex-1 text-left">
          {value.length === 0
            ? <span className="text-gray-400">{placeholder}</span>
            : value.map(v => (
                <span key={v} className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 text-[11px] font-medium px-2 py-0.5 rounded-full border border-blue-200">
                  {v}
                  <button type="button" onClick={e => { e.stopPropagation(); toggle(v); }} className="hover:text-red-500">
                    <X size={10} />
                  </button>
                </span>
              ))
          }
        </span>
        <ChevronDown size={14} className={`text-gray-400 flex-shrink-0 ml-1 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1 w-full z-[9999] bg-white border border-gray-200 rounded-md shadow-lg overflow-hidden">
          {/* Search */}
          <div className="px-2 py-1.5 border-b border-gray-100">
            <div className="flex items-center gap-1.5 px-2 py-1 bg-gray-50 rounded border border-gray-200">
              <Search size={12} className="text-gray-400 flex-shrink-0" />
              <input
                autoFocus
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search..."
                className="flex-1 text-[12px] bg-transparent outline-none text-gray-700 placeholder-gray-400"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} className="text-gray-400 hover:text-gray-600">
                  <X size={11} />
                </button>
              )}
            </div>
          </div>

          {/* Options */}
          <div className="max-h-48 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-[12px] text-gray-400 text-center">No options found</p>
            ) : (
              filtered.map(opt => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => toggle(opt)}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-[13px] hover:bg-blue-50 transition-colors ${
                    value.includes(opt) ? 'text-blue-600 bg-blue-50 font-medium' : 'text-gray-700'
                  }`}
                >
                  <div className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 ${value.includes(opt) ? 'bg-blue-600 border-blue-600' : 'border-gray-300'}`}>
                    {value.includes(opt) && <Check size={10} className="text-white" />}
                  </div>
                  <span>{opt}</span>
                </button>
              ))
            )}
          </div>

          {/* Clear */}
          {value.length > 0 && (
            <div className="border-t border-gray-100 px-2 py-1.5">
              <button
                type="button"
                onClick={() => { onChange([]); setSearch(''); }}
                className="w-full text-[12px] text-gray-500 hover:text-red-500 py-1 transition-colors"
              >
                Clear all ({value.length})
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function CreateIssueModal({ spaceKey, statuses, members, initialDept, onClose, onCreated }: Props) {
  const { createIssue, spaces, user } = useStore(
    useShallow((s) => ({
      createIssue: s.createIssue,
      spaces: s.spaces,
      user: s.user,
    })),
  );

  const [selectedSpaceKey, setSelectedSpaceKey] = useState(spaceKey);
  const [spaceMembers, setSpaceMembers]         = useState<SpaceMember[]>(members);
  // Project Manager's option list used to be a hand-maintained hardcoded
  // name array here that drifted from who actually holds the
  // migration_manager role in User Management. Fetched live instead.
  const [projectManagerOptions, setProjectManagerOptions] = useState<string[]>(['Others']);
  useEffect(() => { api.getProjectManagerOptions().then(setProjectManagerOptions).catch(() => {}); }, []);
  // baseStatuses = the space's own full status list (fallback when the
  // selected queue has no restricted list of its own). spaceStatuses = what
  // the Status dropdown actually shows — narrowed to the selected queue's
  // queueStatuses when it has one, same concept the issue detail page's
  // status dropdown already uses for department workflows.
  const [baseStatuses, setBaseStatuses]         = useState<WorkflowStatus[]>(statuses);
  const [spaceStatuses, setSpaceStatuses]       = useState<WorkflowStatus[]>(statuses);
  const [createIssueFields, setCreateIssueFields] = useState<any[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string>>({});
  const [spaceQueues, setSpaceQueues] = useState<{ id: string; label: string; dept?: string; queueStatuses?: WorkflowStatus[]; memberIds?: string[]; suspendedIds?: string[] }[]>([]);
  const [selectedQueueId, setSelectedQueueId] = useState('');
  const [form, setForm] = useState({
    summary: '',
    description: '',
    type: 'task', priority: 'medium',
    assigneeId: '', storyPoints: '', dueDate: '', statusId: '', combination: [] as string[],
    department: NO_DEPARTMENT_SPACE_KEYS.has(spaceKey.toUpperCase()) ? '' : (initialDept || ''),
    productType: [] as string[], projectManager: [] as string[], productionTicket: '',
    projectPool: '', infraIssueType: '', ticketCategory: '',
  });
  // One independent rich-text value per Migration section (see
  // MIGRATION_SECTION_LABELS above for why these are separate editors
  // rather than one shared region). Concatenated into `description` at
  // submit time -- see handleSubmit.
  const [migrationSections, setMigrationSections] = useState<string[]>(() => MIGRATION_SECTION_LABELS.map(() => ''));
  const [migrationUploading, setMigrationUploading] = useState<boolean[]>(() => MIGRATION_SECTION_LABELS.map(() => false));
  const isMigrationDept = form.department.toLowerCase() === 'migration';
  // Live "does a ticket like this already exist?" check, shown below the
  // Summary field per explicit request -- debounced so it doesn't fire a
  // request on every keystroke, and cancels a stale in-flight request if
  // the user keeps typing before it resolves.
  const [similarIssues, setSimilarIssues] = useState<Array<{ key: string; displayKey: string; summary: string; status: string; statusCategory: string; matchPercent: number; isExactMatch: boolean }>>([]);
  const [similarLoading, setSimilarLoading] = useState(false);
  // Distinguishes "haven't searched yet" (summary still too short) from
  // "searched and found nothing" -- per explicit request, the latter case
  // needs its own "no related ticket found" message, not just silence.
  const [similarSearched, setSimilarSearched] = useState(false);
  // Related KB articles, fetched alongside the similar-ticket check so the
  // reporter can read an existing article before raising the ticket.
  const [similarKb, setSimilarKb] = useState<Array<{ id: string; title: string; excerpt: string; authorName: string | null; matchPercent: number }>>([]);
  // The AI queue doesn't want related-ticket or KB/case-study suggestions
  // while creating a ticket, per explicit request.
  const isAiQueue = form.department.trim().toLowerCase() === 'ai';
  useEffect(() => {
    if (!selectedSpaceKey || isAiQueue || form.summary.trim().length < 8) { setSimilarIssues([]); setSimilarKb([]); setSimilarSearched(false); return; }
    let cancelled = false;
    setSimilarLoading(true);
    const timer = setTimeout(() => {
      Promise.all([
        api.getSimilarIssues(selectedSpaceKey, form.summary, form.description)
          .then((res) => { if (!cancelled) setSimilarIssues(res.matches || []); })
          .catch(() => { if (!cancelled) setSimilarIssues([]); }),
        api.getSimilarKbArticles(form.summary, form.description)
          .then((res) => { if (!cancelled) setSimilarKb(res.matches || []); })
          .catch(() => { if (!cancelled) setSimilarKb([]); }),
      ]).finally(() => { if (!cancelled) { setSimilarLoading(false); setSimilarSearched(true); } });
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [selectedSpaceKey, isAiQueue, form.summary, form.description]);

  const [summaryError, setSummaryError] = useState(false);
  const [queueError, setQueueError]                 = useState(false);
  const [ticketCategoryError, setTicketCategoryError] = useState(false);
  const [combinationError, setCombinationError]     = useState(false);
  const [productTypeError, setProductTypeError]     = useState(false);
  const [projectManagerError, setProjectManagerError] = useState(false);
  const [projectPoolError, setProjectPoolError]       = useState(false);
  const [infraIssueTypeError, setInfraIssueTypeError] = useState(false);
  // "Other" lets the reporter type an Infra issue type not in the fixed
  // list -- tracked separately from form.infraIssueType (which holds
  // whatever free text they type) so the <select> can stay on the "Other"
  // option while that text doesn't match any of the real list entries.
  const [infraIssueTypeOther, setInfraIssueTypeOther] = useState(false);
  // Admin-configured custom fields (e.g. "Project Pool") each carry their own
  // `required` flag from Settings > Custom Fields, but nothing here ever
  // read it -- the field rendered with no asterisk and Create succeeded even
  // when it was left blank, regardless of what the admin had configured.
  // Keyed by field id since the set of custom fields is dynamic per space.
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, boolean>>({});
  const [error, setError]               = useState('');
  // Ticket was created but some custom fields failed to save -- keep the
  // modal open to say so; Continue/close then hands the ticket to onCreated.
  const [postCreateWarning, setPostCreateWarning] = useState<{ issue: any; text: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const leftPanelRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading]           = useState(false);
  const [uploading, setUploading]       = useState(false);
  const [infoBannerVisible, setInfoBannerVisible] = useState(true);
  const [requestTypeOpen, setRequestTypeOpen]     = useState(false);

  const currentSpace = spaces.find(s => s.key === selectedSpaceKey);

  // Load members & statuses when space changes
  useEffect(() => {
    if (selectedSpaceKey !== spaceKey) {
      api.getSpace(selectedSpaceKey).then((space: any) => {
        setSpaceMembers(space.members || []);
        setBaseStatuses(space.statuses || []);
      }).catch(() => {});
    } else {
      setSpaceMembers(members);
      setBaseStatuses(statuses);
    }
  }, [selectedSpaceKey]);

  // Migration board tickets must always start with the fixed, locked
  // description headings (RichTextEditor enforces that they can't be
  // removed/edited afterward) -- insert them the moment Migration becomes
  // the selected space, but only while the description is still empty so a
  // reporter's own typed content is never clobbered.
  useEffect(() => {
    if (selectedSpaceKey === 'L1BOAR') {
      setForm(f => (f.description.trim() ? f : { ...f, description: MIGRATION_DESCRIPTION_TEMPLATE_HTML }));
    }
  }, [selectedSpaceKey]);

  // Load queues for the selected space — keep each queue's own queueStatuses
  // so the Status dropdown can be narrowed to whatever that specific queue's
  // workflow allows (e.g. Dev queue vs Migration queue each having a
  // different, smaller set of valid statuses).
  useEffect(() => {
    const builtIn = [
      { id: 'all-open',      label: 'All Open' },
      { id: 'unassigned',    label: 'Unassigned' },
      { id: 'assigned',      label: 'Assigned' },
      { id: 'my-queue',      label: 'My Queue' },
      { id: 'all-requests',  label: 'All Requests' },
    ];
    api.request<any[]>(`custom-queues/${selectedSpaceKey}`).then((q) => {
      const custom = (q || []).map((cq: any) => ({
        id: cq.id, label: cq.name, dept: cq.name,
        queueStatuses: cq.queueStatuses,
        memberIds: cq.memberIds, suspendedIds: cq.suspendedIds,
      }));
      setSpaceQueues([...builtIn, ...custom]);
    }).catch(() => {
      setSpaceQueues(builtIn);
    });
  }, [selectedSpaceKey]);

  const selectedQueue = form.department
    ? spaceQueues.find(q => q.dept?.toLowerCase() === form.department.toLowerCase())
    : undefined;

  // Pre-Sales and QA tickets don't have a project manager assigned at creation time.
  // Infra tickets don't have one either, by request -- same exemption, one more dept.
  // 'pre-sales-team' added after the standalone "Pre-Sales" queue was merged
  // into it and deleted -- this exemption otherwise silently stopped
  // applying to every ticket created there from that point on.
  // Matched ignoring case, spaces and dashes so "Pre-Sales-Team",
  // "Pre-Sales Team", "Presales" etc. all count.
  const deptLetters = form.department.toLowerCase().replace(/[^a-z]/g, '');
  const isPresalesForm = deptLetters === 'presales' || deptLetters === 'presalesteam';
  // AI queue: Combination, Product Type, Project Pool, Project Manager and
  // Ticket Category are all optional, by request.
  const isAIForm = deptLetters === 'ai' || deptLetters === 'aiteam';
  const skipsProjectManager = isPresalesForm || isAIForm || ['qa', 'infra'].includes(form.department.trim().toLowerCase());
  // Infra keeps Combination, Product Type, and Project Pool on the form
  // (still useful data to capture when known) but, unlike every other
  // migration-style department, never requires them to create a ticket --
  // by request.
  const skipsInfraOptionalFields = form.department.trim().toLowerCase() === 'infra';
  // Combination / Product Type / Project Pool optional: Infra and AI.
  const migrationFieldsOptional = skipsInfraOptionalFields || isAIForm;
  // IT Administration's own board never requires Infra Issue Type -- by
  // request. Every other board keeps it required when department is Infra.
  const isITAdminBoard = selectedSpaceKey.toUpperCase() === 'IA';
  // Not required for a QA-queue ticket either, by request -- same exemption
  // shape as skipsProjectManager above, just for this one field: QA's own
  // tickets don't fit the "what kind of problem" categories this field
  // offers, regardless of which board the QA queue lives on.
  const ticketCategoryRequired = !OPTIONAL_TICKET_CATEGORY_SPACE_KEYS.has(selectedSpaceKey.toUpperCase())
    && form.department.trim().toLowerCase() !== 'qa'
    // Pre-Sales-Team picks a Work Type instead -- Ticket Category is optional there, by request.
    && !isPresalesForm && !isAIForm;
  const showMigrationFields = !NON_MIGRATION_SPACE_KEYS.has(selectedSpaceKey.toUpperCase());

  // Narrow the Status dropdown to the selected queue's own status list, same
  // as the issue detail page's department status dropdown already does —
  // falls back to the space's full list when the queue has no restricted one.
  const hasDeptQueues = spaceQueues.some(q => !!q.dept);
  useEffect(() => {
    // Selected a queue but it has no status list of its own configured — use
    // the minimal default rather than the space's entire unscoped list. If
    // this space routes through departments at all but none is picked yet,
    // show that same minimal default too — the full unscoped list (every
    // status ever used on every board) is never a useful thing to show here,
    // and a department must be chosen before the ticket can be created
    // anyway. Only spaces with no department concept at all fall back to
    // the space's full list, since there's no queue context to narrow by.
    const nextStatuses = selectedQueue?.queueStatuses?.length
      ? selectedQueue.queueStatuses
      : selectedQueue || hasDeptQueues
      ? DEFAULT_QUEUE_STATUSES
      : baseStatuses;
    setSpaceStatuses(nextStatuses);
    // If the currently-selected status isn't valid for this queue, clear it
    // so the "Set default status" effect below picks a valid one.
    if (form.statusId && !nextStatuses.some(s => s.id === form.statusId)) {
      setForm(f => ({ ...f, statusId: '' }));
    }
  }, [selectedQueue, baseStatuses, hasDeptQueues]);

  // Assignee options — only members with access to the selected queue (its
  // memberIds, minus anyone suspended from it), not every member of the whole
  // space. Falls back to full space membership when the queue has no
  // configured member list (or no queue is selected).
  const assigneeOptions = (() => {
    const memberIds = selectedQueue?.memberIds;
    if (!memberIds?.length) return spaceMembers;
    const suspended = new Set((selectedQueue as any)?.suspendedIds || []);
    const allowed = new Set(memberIds.filter((id: string) => !suspended.has(id)));
    return spaceMembers.filter(m => allowed.has(m.id));
  })();

  // If the currently-selected assignee has no access to the newly-selected
  // queue, clear it rather than silently keeping an invalid assignment.
  useEffect(() => {
    if (form.assigneeId && !assigneeOptions.some(m => m.id === form.assigneeId)) {
      setForm(f => ({ ...f, assigneeId: '' }));
    }
  }, [selectedQueue]);

  // Load custom fields enabled for Create Issue for the selected space
  useEffect(() => {
    const space = spaces.find(s => s.key === selectedSpaceKey);
    if (!space) return;
    api.getCustomFields().then((fields: any[]) => {
      const enabled = fields.filter((f: any) => {
        if (f.isDeleted) return false;
        const createIds: string[] = Array.isArray(f.createIssueSpaceIds) ? f.createIssueSpaceIds : [];
        return createIds.includes(space.id);
      });
      setCreateIssueFields(enabled);
    }).catch(() => {});
  }, [selectedSpaceKey, spaces]);

  // Set default status
  useEffect(() => {
    if (spaceStatuses.length > 0 && !form.statusId) {
      // The final `spaceStatuses[0]` fallback picks whatever's literally
      // FIRST in the list, with no regard for whether it's even a sane
      // starting state -- confirmed for real: a new Infra ticket seeded
      // with "Waiting for L3" (an unrelated in-progress-category status
      // from the space's generic, unscoped status list, which has no
      // meaningful ordering) as if it were the ticket's open/initial
      // state. Prefer any category:'todo' status over that blind
      // positional fallback -- still not a perfect match for "Open"
      // specifically, but never something that's semantically already
      // in-progress or done.
      const def = spaceStatuses.find(s => s.name.toLowerCase() === 'open')
        || spaceStatuses.find(s => s.name.toLowerCase() === 'to do')
        || spaceStatuses.find(s => s.name.toLowerCase() === 'todo')
        || spaceStatuses.find(s => s.category === 'todo')
        || spaceStatuses[0];
      setForm(f => ({ ...f, statusId: def.id }));
    }
  }, [spaceStatuses]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    // Already created (with a field warning): never create a second copy.
    if (postCreateWarning) { onCreated(postCreateWarning.issue); return; }
    if (loading) return;

    const missingSummary        = !form.summary.trim();
    // Only require a queue when this space actually has queues to pick from
    const missingQueue          = queueOptions.length > 0 && !form.department;
    const missingTicketCategory = ticketCategoryRequired && !form.ticketCategory;
    const missingCombination    = showMigrationFields && !migrationFieldsOptional && form.combination.length === 0;
    const missingProductType    = showMigrationFields && !migrationFieldsOptional && form.productType.length === 0;
    const missingProjectManager = showMigrationFields && form.projectManager.length === 0 && !skipsProjectManager;
    const missingProjectPool    = showMigrationFields && !migrationFieldsOptional && !form.projectPool.trim();
    const missingInfraIssueType = skipsInfraOptionalFields && !isITAdminBoard && !form.infraIssueType.trim();
    const missingCustomFields = createIssueFields.filter((cf: any) => cf.required && !String(customFieldValues[cf.id] || '').trim());

    setSummaryError(missingSummary);
    setQueueError(missingQueue);
    setTicketCategoryError(missingTicketCategory);
    setCombinationError(missingCombination);
    setProductTypeError(missingProductType);
    setProjectManagerError(missingProjectManager);
    setProjectPoolError(missingProjectPool);
    setInfraIssueTypeError(missingInfraIssueType);
    setCustomFieldErrors(Object.fromEntries(missingCustomFields.map((cf: any) => [cf.id, true])));

    if (missingSummary || missingQueue || missingTicketCategory || missingCombination || missingProductType || missingProjectManager || missingProjectPool || missingInfraIssueType || missingCustomFields.length > 0) {
      const missingLabels = [
        missingSummary && 'Summary',
        missingQueue && 'Queue',
        missingTicketCategory && 'Ticket Category',
        missingCombination && 'Combination',
        missingProductType && 'Product Type',
        missingProjectManager && 'Project Manager',
        missingProjectPool && 'Project Pool',
        missingInfraIssueType && 'Infra Issue Type',
        ...missingCustomFields.map((cf: any) => cf.name),
      ].filter(Boolean);
      setError(`Please fill in the required field${missingLabels.length > 1 ? 's' : ''}: ${missingLabels.join(', ')}`);
      // After the red states render: bring the first invalid field into view and focus it.
      setTimeout(() => {
        const root = modalRef.current;
        if (!root) return;
        const firstInvalid = root.querySelector<HTMLElement>('.border-red-400, .border-red-300, .ring-red-300');
        if (!firstInvalid || !leftPanelRef.current?.contains(firstInvalid)) leftPanelRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        if (!firstInvalid) return;
        firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const focusable = firstInvalid.matches('input, select, textarea, button')
          ? firstInvalid
          : firstInvalid.querySelector<HTMLElement>('input, select, textarea, button');
        focusable?.focus({ preventScroll: true });
      }, 0);
      return;
    }
    if (uploading || migrationUploading.some(Boolean)) { setError('Please wait for attachments to finish uploading before creating.'); return; }
    setError('');
    setLoading(true);
    try {
      // Each Migration section is its own isolated editor (see
      // MIGRATION_SECTION_LABELS above) -- concatenate them into the one
      // `description` field the backend actually stores. A section left
      // untouched still shows its heading with nothing under it, same as
      // any optional field someone skipped.
      const rawDescription = isMigrationDept
        ? MIGRATION_SECTION_LABELS.map((label, i) => `<p><strong>${i + 1}. ${label}</strong></p>${migrationSections[i] || ''}`).join('')
        : form.description;
      // Backstop for a URL typed as the very last thing in a field, with
      // nothing typed after it -- RichTextEditor's own live handlers
      // (space-triggered, and on blur) should already catch this, but this
      // runs as a plain string pass right before saving regardless of
      // whether either of those fired in time.
      const description = linkifyPlainUrls(rawDescription);
      const newIssue = await createIssue({
        spaceKey: selectedSpaceKey,
        summary: form.summary,
        description,
        type: form.type,
        priority: form.priority,
        assigneeId: form.assigneeId || undefined,
        dueDate: form.dueDate || undefined,
        statusId: form.statusId || undefined,
        combination: form.combination.length > 0 ? form.combination.join(', ') : undefined,
        productType: form.productType.length > 0 ? form.productType.join(', ') : undefined,
        projectManager: form.projectManager.length > 0 ? form.projectManager.join(', ') : undefined,
        productionTicket: form.productionTicket || undefined,
        projectPool: form.projectPool || undefined,
        infraIssueType: form.infraIssueType || undefined,
        ticketCategory: form.ticketCategory || undefined,
        ...(form.department
          ? { department: form.department }
          : initialDept && !NO_DEPARTMENT_SPACE_KEYS.has(selectedSpaceKey.toUpperCase())
          ? { department: initialDept }
          : {}),
      });
      // Pre-Sales reply guard (server side): a "Re:"/"Fw:" on an existing
      // Pre-Sales thread was added as a comment on that ticket instead of
      // creating a duplicate. Don't touch the existing ticket's fields.
      if ((newIssue as any)?.mergedAsComment) {
        const key = (newIssue as any)?.cfKey ?? newIssue?.key ?? 'the existing ticket';
        setPostCreateWarning({
          issue: newIssue,
          text: `This is a reply on an existing Pre-Sales thread, so it was added as a comment on ${key} instead of creating a duplicate ticket.`,
        });
        leftPanelRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      // Save custom field values -- count failures instead of swallowing them.
      const failedFields: string[] = [];
      if (newIssue?.id) {
        await Promise.all(
          Object.entries(customFieldValues)
            .filter(([, v]) => v)
            .map(([fieldId, value]) => api.setCustomFieldValue(newIssue.id, fieldId, value).catch(() => {
              failedFields.push(createIssueFields.find((f: any) => f.id === fieldId)?.name || fieldId);
            }))
        );
      }
      if (failedFields.length > 0) {
        const key = newIssue?.cfKey ?? newIssue?.key ?? 'The ticket';
        setPostCreateWarning({
          issue: newIssue,
          text: `Ticket ${key} created, but ${failedFields.length} field${failedFields.length > 1 ? 's were' : ' was'} not saved: ${failedFields.join(', ')}. Open the ticket to fill ${failedFields.length > 1 ? 'them' : 'it'} in.`,
        });
        leftPanelRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      onCreated(newIssue);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const update = (field: string, value: any) => {
    setForm(f => {
      const next = { ...f, [field]: value };
      // Switching queue can change which work-type list applies (see
      // PRESALES_TEAM_WORK_TYPES above) -- if the currently-picked type
      // isn't one of the new list's options, fall back to its first entry
      // instead of silently keeping an option that's no longer shown.
      if (field === 'department') {
        const nextTypes = String(value).trim().toLowerCase() === 'pre-sales-team' ? PRESALES_TEAM_WORK_TYPES : WORK_TYPES;
        if (!nextTypes.some(t => t.value === next.type)) next.type = nextTypes[0].value;
      }
      return next;
    });
    if (field === 'summary' && value.trim()) setSummaryError(false);
    if (field === 'department' && value) setQueueError(false);
    if (field === 'ticketCategory' && value) setTicketCategoryError(false);
    if (field === 'combination' && Array.isArray(value) && value.length > 0) setCombinationError(false);
    if (field === 'productType' && Array.isArray(value) && value.length > 0) setProductTypeError(false);
    if (field === 'projectManager' && Array.isArray(value) && value.length > 0) setProjectManagerError(false);
    if (field === 'projectPool' && value) setProjectPoolError(false);
    if (field === 'infraIssueType' && value) setInfraIssueTypeError(false);
  };

  const selectedAssignee = spaceMembers.find(m => m.id === form.assigneeId);
  const activeWorkTypes = form.department.trim().toLowerCase() === 'pre-sales-team' ? PRESALES_TEAM_WORK_TYPES : WORK_TYPES;
  const workTypeLabel = activeWorkTypes.find(t => t.value === form.type)?.label || activeWorkTypes[0].label;
  // Real department destinations only — the built-in entries (Unassigned/Assigned/My
  // Queue/All Requests) are list-filter views, not places a new ticket can be routed to.
  // Non-admins only see queues they're a member of (and not suspended from) — same
  // access rule as the Queues overview page, so this list matches what they can open.
  const isAdmin = user?.role === 'admin';
  const queueOptions = NO_DEPARTMENT_SPACE_KEYS.has(selectedSpaceKey.toUpperCase()) ? [] : Array.from(new Set(
    spaceQueues
      .filter(q => !!q.dept)
      .filter(q => isAdmin || (
        (q.memberIds || []).includes(user?.id || '') && !(q.suspendedIds || []).includes(user?.id || '')
      ))
      .map(q => q.dept as string)
  ));

  // A user restricted to a single queue (e.g. a Migration engineer/manager who
  // only has access to the Migration queue) has nothing to actually choose —
  // opening Create from the space itself (rather than from inside that
  // queue's own "All Tickets" view, which passes initialDept from the URL)
  // otherwise leaves department blank until they manually pick it, which also
  // hides department-specific UI like the Migration description template
  // until they do. Default straight to the only option they have.
  useEffect(() => {
    if (!form.department && queueOptions.length === 1) {
      setForm(f => (f.department ? f : { ...f, department: queueOptions[0] }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueOptions.join('|'), form.department]);

  // X / Cancel: ask before throwing away typed content; after a create-with-warning, hand the ticket over.
  const typedDescription = form.description === MIGRATION_DESCRIPTION_TEMPLATE_HTML ? '' : String(form.description || '');
  const hasTypedContent = !!form.summary.trim()
    || !!typedDescription.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
    || /<img\b/i.test(typedDescription)
    || migrationSections.some(s => !!String(s || '').replace(/<[^>]*>/g, '').trim());
  const requestClose = () => {
    if (postCreateWarning) { onCreated(postCreateWarning.issue); return; }
    if (loading) return;
    if (hasTypedContent) { setConfirmDiscard(true); return; }
    onClose();
  };

  const categoryOrder: Record<string, number> = { todo: 0, in_progress: 1, done: 3 };
  const sortedStatuses = [...spaceStatuses].sort((a, b) => {
    const ac = (a as any).category as string | undefined;
    const bc = (b as any).category as string | undefined;
    const ao = ac !== undefined ? (categoryOrder[ac] ?? 2) : 2;
    const bo = bc !== undefined ? (categoryOrder[bc] ?? 2) : 2;
    return ao - bo;
  });
  // A new ticket starts in a to-do status; keep the current pick listed even if it isn't one.
  const statusOptions = (() => {
    if (!sortedStatuses.some(s => (s as any).category === 'todo')) return sortedStatuses;
    return sortedStatuses.filter(s => (s as any).category === 'todo' || s.id === form.statusId);
  })();

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div ref={modalRef} className="bg-white rounded-xl w-full max-w-[960px] max-h-[92vh] flex flex-col shadow-2xl">

        {/* ── Header ── */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <IssueTypeIcon type={form.type || 'task'} size={18} />
              <h2 className="text-[15px] font-semibold text-gray-900">Create {workTypeLabel}</h2>
            </div>
            {currentSpace && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-100 rounded-full">
                <div className="w-4 h-4 rounded flex items-center justify-center bg-blue-600">
                  <SpaceIcon icon={currentSpace.icon} spaceKey={currentSpace.key} size="sm" />
                </div>
                <span className="text-[12px] text-gray-600 font-medium">{currentSpace.name}</span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-0.5">
            <button onClick={requestClose} title="Close" aria-label="Close" className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors"><X size={15} /></button>
          </div>
        </div>

        {/* ── Body: two-column layout ── */}
        <div className="flex-1 overflow-hidden flex min-h-0">

          {/* Left panel — summary + description */}
          <div ref={leftPanelRef} className="flex-1 overflow-y-auto px-6 py-5 border-r border-gray-100">
            {error && (
              <div className="flex items-center gap-2 bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-md text-sm mb-4">
                <AlertCircle size={14} className="flex-shrink-0" />
                {error}
              </div>
            )}
            {postCreateWarning && (
              <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 text-amber-800 px-3 py-2 rounded-md text-sm mb-4">
                <AlertCircle size={14} className="flex-shrink-0" />
                {postCreateWarning.text}
              </div>
            )}

            {/* Summary */}
            <div className="mb-5">
              <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                Summary <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={form.summary}
                onChange={e => update('summary', e.target.value)}
                className={`w-full px-3 py-2.5 border rounded-lg text-[13px] focus:outline-none focus:ring-2 placeholder-gray-400 ${
                  summaryError
                    ? 'border-red-400 focus:ring-red-300 bg-red-50'
                    : 'border-gray-300 focus:ring-blue-500 focus:border-blue-500'
                }`}
                placeholder="What needs to be done?"
                autoFocus
              />
              {summaryError && (
                <div className="flex items-center gap-1.5 mt-1.5">
                  <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                  <p className="text-[12px] text-red-600 font-medium">Summary is required</p>
                </div>
              )}
              {similarLoading && (
                <p className="text-[12px] text-gray-400 mt-1.5">Checking for similar tickets…</p>
              )}
              {!similarLoading && similarIssues.length > 0 && (
                <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 overflow-hidden">
                  <div className="px-3 py-1.5 text-[11px] font-semibold text-amber-800 uppercase tracking-wide border-b border-amber-200">
                    Possibly related tickets
                  </div>
                  <div className="divide-y divide-amber-100">
                    {similarIssues.map((m) => (
                      <a
                        key={m.key}
                        href={`/issues/${m.displayKey}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 px-3 py-2 hover:bg-amber-100 transition-colors"
                      >
                        <span className={`shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded ${m.isExactMatch ? 'bg-red-600 text-white' : 'bg-amber-200 text-amber-800'}`}>
                          {m.isExactMatch ? '100% MATCH' : `${m.matchPercent}% match`}
                        </span>
                        <span className="text-[12px] font-semibold text-indigo-600 shrink-0">{m.displayKey}</span>
                        <span className="text-[12px] text-gray-700 truncate">{m.summary}</span>
                        <span className="text-[11px] text-gray-400 shrink-0 ml-auto">{m.status}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
              {!similarLoading && similarKb.length > 0 && (
                <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50 overflow-hidden">
                  <div className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-blue-800 uppercase tracking-wide border-b border-blue-200">
                    <BookOpen size={12} />
                    Related KB articles — this may already be answered
                  </div>
                  <div className="divide-y divide-blue-100">
                    {similarKb.map((a) => (
                      <a
                        key={a.id}
                        href={`/kb?id=${encodeURIComponent(a.id)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-start gap-2 px-3 py-2 hover:bg-blue-100 transition-colors"
                      >
                        <span className="shrink-0 mt-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-200 text-blue-800">
                          {a.matchPercent}% match
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12px] font-semibold text-indigo-600 truncate">{a.title}</span>
                          {a.excerpt && <span className="block text-[11px] text-gray-500 truncate">{a.excerpt}</span>}
                        </span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Description */}
            <div className="mb-5">
              <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">Description</label>
              {isMigrationDept ? (
                <div className="flex flex-col gap-1">
                  {MIGRATION_SECTION_LABELS.map((label, i) => (
                    <div key={label} className="border border-gray-200 rounded-lg p-2.5">
                      <p className="text-[12.5px] font-semibold text-gray-600 mb-1">{i + 1}. {label}</p>
                      <RichTextEditor
                        value={migrationSections[i]}
                        onChange={v => setMigrationSections(prev => prev.map((x, idx) => (idx === i ? v : x)))}
                        placeholder=""
                        minHeight="70px"
                        onUploadingChange={u => setMigrationUploading(prev => prev.map((x, idx) => (idx === i ? u : x)))}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <RichTextEditor
                  value={form.description}
                  onChange={v => update('description', v)}
                  placeholder="Add a description… paste or drag images, use the toolbar to format"
                  minHeight="280px"
                  onUploadingChange={setUploading}
                />
              )}
            </div>

            {showMigrationFields && (
              <>
                {/* Combination */}
                <div className="mb-4">
                  <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                    Combination {!migrationFieldsOptional && <span className="text-red-500">*</span>}
                  </label>
                  <div className={combinationError ? 'rounded-lg ring-2 ring-red-300' : ''}>
                    <MultiSelectDropdown
                      value={form.combination}
                      onChange={v => update('combination', v)}
                      options={COMBINATION_OPTIONS}
                      placeholder="Select combinations..."
                    />
                  </div>
                  {combinationError && (
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                      <p className="text-[12px] text-red-600 font-medium">Combination is required</p>
                    </div>
                  )}
                </div>

                {/* Product Type */}
                <div className="mb-4">
                  <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                    Product Type {!migrationFieldsOptional && <span className="text-red-500">*</span>}
                  </label>
                  <div className={productTypeError ? 'rounded-lg ring-2 ring-red-300' : ''}>
                    <MultiSelectDropdown
                      value={form.productType}
                      onChange={v => update('productType', v)}
                      options={['Content Migration','Email Migration','Message Migration','Board Migration','CF Connect','CF Manage','UI','others','Others']}
                      placeholder="Select product type..."
                    />
                  </div>
                  {productTypeError && (
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                      <p className="text-[12px] text-red-600 font-medium">Product Type is required</p>
                    </div>
                  )}
                </div>

                {/* Production Ticket */}
                <div className="mb-4">
                  <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">Production Ticket</label>
                  <select
                    value={form.productionTicket}
                    onChange={e => update('productionTicket', e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                  >
                    <option value="">Select Production Ticket</option>
                    <option value="Operational Support">Operational Support</option>
                    <option value="Code Fixes">Code Fixes</option>
                    <option value="Permanent Fix">Permanent Fix</option>
                  </select>
                </div>

                {/* Project Pool */}
                <div className="mb-4">
                  <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                    Project Pool {!migrationFieldsOptional && <span className="text-red-500">*</span>}
                  </label>
                  <select
                    value={form.projectPool}
                    onChange={e => update('projectPool', e.target.value)}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-[13px] focus:outline-none focus:ring-2 bg-white",
                      projectPoolError ? 'border-red-300 ring-2 ring-red-300 focus:ring-red-300' : 'border-gray-300 focus:ring-blue-500',
                    )}
                  >
                    <option value="">Select Project Pool</option>
                    <option value="ENT">ENT</option>
                    <option value="SMB">SMB</option>
                    <option value="Other">Other</option>
                  </select>
                  {projectPoolError && (
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                      <p className="text-[12px] text-red-600 font-medium">Project Pool is required</p>
                    </div>
                  )}
                </div>

                {/* Infra Issue Type -- shown on every ticket (by request), required
                    only when the ticket is actually going to Infra, except on
                    the IT Administration board itself (also by request) */}
                <div className="mb-4">
                  <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                    Infra Issue Type {skipsInfraOptionalFields && !isITAdminBoard && <span className="text-red-500">*</span>}
                  </label>
                  <select
                    value={infraIssueTypeOther ? '__other__' : form.infraIssueType}
                    onChange={e => {
                      if (e.target.value === '__other__') {
                        setInfraIssueTypeOther(true);
                        update('infraIssueType', '');
                      } else {
                        setInfraIssueTypeOther(false);
                        update('infraIssueType', e.target.value);
                      }
                    }}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-[13px] focus:outline-none focus:ring-2 bg-white",
                      infraIssueTypeError ? 'border-red-300 ring-2 ring-red-300 focus:ring-red-300' : 'border-gray-300 focus:ring-blue-500',
                    )}
                  >
                    <option value="">Select Infra Issue Type</option>
                    {INFRA_ISSUE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                    <option value="__other__">Other</option>
                  </select>
                  {infraIssueTypeOther && (
                    <input
                      type="text"
                      autoFocus
                      value={form.infraIssueType}
                      onChange={e => update('infraIssueType', e.target.value)}
                      placeholder="Type the Infra issue type"
                      className={cn(
                        "w-full rounded-lg border px-3 py-2 text-[13px] focus:outline-none focus:ring-2 bg-white mt-2",
                        infraIssueTypeError ? 'border-red-300 ring-2 ring-red-300 focus:ring-red-300' : 'border-gray-300 focus:ring-blue-500',
                      )}
                    />
                  )}
                  {infraIssueTypeError && (
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                      <p className="text-[12px] text-red-600 font-medium">Infra Issue Type is required</p>
                    </div>
                  )}
                </div>

                {/* Project Manager */}
                <div className="mb-4">
                  <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                    Project Manager {!skipsProjectManager && <span className="text-red-500">*</span>}
                  </label>
                  <div className={projectManagerError ? 'rounded-lg ring-2 ring-red-300' : ''}>
                    <MultiSelectDropdown
                      value={form.projectManager}
                      onChange={v => update('projectManager', v)}
                      options={projectManagerOptions}
                      placeholder="Select project manager..."
                    />
                  </div>
                  {projectManagerError && (
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                      <p className="text-[12px] text-red-600 font-medium">Project Manager is required</p>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Dynamic custom fields */}
            {createIssueFields.length > 0 && (
              <>
                <hr className="my-4 border-gray-100" />
                {createIssueFields.map((cf: any) => {
                  const cfHasErr = Boolean(customFieldErrors[cf.id]);
                  const setCfValue = (v: string) => {
                    setCustomFieldValues(p => ({ ...p, [cf.id]: v }));
                    if (v.trim()) setCustomFieldErrors(p => { const n = { ...p }; delete n[cf.id]; return n; });
                  };
                  const cfInputClass = (base: string) => cn(base, cfHasErr ? 'border-red-400 focus:ring-red-400' : 'border-gray-300 focus:ring-blue-500');
                  return (
                  <div key={cf.id} className="mb-4">
                    <label className="block text-[13px] font-semibold text-gray-700 mb-1.5">
                      {cf.name} {cf.required && <span className="text-red-500">*</span>}
                    </label>
                    {(cf.fieldType === 'select-multi' || cf.fieldType === 'Select List (multiple choices)') && Array.isArray(cf.options) && cf.options.length > 0 ? (
                      /* Multiple choice: pick several, stored comma-separated like the ticket page does. */
                      <div className={cfHasErr ? 'rounded-lg ring-2 ring-red-300' : ''}>
                        <MultiSelectDropdown
                          value={String(customFieldValues[cf.id] || '').split(',').map(s => s.trim()).filter(Boolean)}
                          onChange={(v: string[]) => setCfValue(v.join(', '))}
                          options={cf.options}
                          placeholder="Select…"
                        />
                      </div>
                    ) : (cf.fieldType === 'select' || cf.fieldType === 'Select List (single choice)') && Array.isArray(cf.options) && cf.options.length > 0 ? (
                      <div className="relative">
                        <select
                          value={customFieldValues[cf.id] || ''}
                          onChange={e => setCfValue(e.target.value)}
                          className={cfInputClass("w-full px-3 pr-8 py-2 bg-white border rounded-lg text-[13px] appearance-none focus:outline-none focus:ring-2")}
                        >
                          <option value="">Select…</option>
                          {cf.options.map((o: string) => <option key={o} value={o}>{o}</option>)}
                        </select>
                        <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                      </div>
                    ) : cf.fieldType === 'date' ? (
                      <input type="date" value={customFieldValues[cf.id] || ''}
                        onChange={e => setCfValue(e.target.value)}
                        className={cfInputClass("w-full px-3 py-2 border rounded-lg text-[13px] focus:outline-none focus:ring-2")} />
                    ) : cf.fieldType === 'number' ? (
                      <input type="number" value={customFieldValues[cf.id] || ''}
                        onChange={e => setCfValue(e.target.value)}
                        className={cfInputClass("w-full px-3 py-2 border rounded-lg text-[13px] focus:outline-none focus:ring-2")} />
                    ) : (cf.type === 'User' || cf.fieldType === 'user') ? (
                      <div className="relative">
                        <select
                          value={customFieldValues[cf.id] || ''}
                          onChange={e => setCfValue(e.target.value)}
                          className={cfInputClass("w-full px-3 pr-8 py-2 bg-white border rounded-lg text-[13px] appearance-none focus:outline-none focus:ring-2")}
                        >
                          <option value="">Select user…</option>
                          {spaceMembers.map(m => (
                            <option key={m.id} value={`${m.firstName} ${m.lastName}`}>{m.firstName} {m.lastName}</option>
                          ))}
                        </select>
                        <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                      </div>
                    ) : (
                      <input type="text" value={customFieldValues[cf.id] || ''}
                        onChange={e => setCfValue(e.target.value)}
                        className={cfInputClass("w-full px-3 py-2 border rounded-lg text-[13px] focus:outline-none focus:ring-2")}
                        placeholder={`Enter ${cf.name.toLowerCase()}…`} />
                    )}
                    {cfHasErr && <p className="mt-1 text-[12px] text-red-600 font-medium">{cf.name} is required</p>}
                  </div>
                  );
                })}
              </>
            )}
          </div>

          {/* Right panel — metadata */}
          <div className="w-[280px] flex-shrink-0 overflow-y-auto px-5 py-5 bg-gray-50/50">
            <p className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider mb-4">Details</p>

            {/* Space */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">
                Space <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                {currentSpace && (
                  <div className="absolute left-2.5 top-1/2 -translate-y-1/2 flex items-center pointer-events-none">
                    <div className="w-4 h-4 rounded flex items-center justify-center bg-blue-600">
                      <SpaceIcon icon={currentSpace.icon} spaceKey={currentSpace.key} size="sm" />
                    </div>
                  </div>
                )}
                <select
                  value={selectedSpaceKey}
                  onChange={e => {
                    // form.department can arrive pre-filled from a completely
                    // different context (initialDept -- the URL's ?dept= or a
                    // queue id from wherever "+Create" was clicked), which is
                    // only ever meaningful for the space the modal opened on.
                    // Switching to a DIFFERENT space here never cleared it, so
                    // that stale department silently rode along into the new
                    // space's create request even when it has no matching
                    // queue at all. Confirmed for real: an "Infra"-pre-filled
                    // create, switched to IT Administration (a board with no
                    // department routing whatsoever at the time), still
                    // created the ticket with current_department='Infra' and
                    // started a real Infra SLA clock for it -- IA-25 / CF-31525.
                    //
                    // Clearing form.department here isn't enough by itself --
                    // spaceQueues (and the queueOptions derived from it) still
                    // holds the OLD space's queues until the async
                    // `custom-queues/{key}` fetch for the new space resolves.
                    // If the old space happened to have exactly one queue
                    // (e.g. IT Administration's sole "Infra" queue), the
                    // auto-default effect below (queueOptions.length === 1)
                    // fires on that stale intermediate render and immediately
                    // re-stamps the NEW space's department with the OLD
                    // space's queue name, before the real (possibly empty)
                    // queue list for the new space ever loads. Confirmed for
                    // real: switching from IT Administration to SAT_Board
                    // left form.department = 'infra', wrongly requiring
                    // "Infra Issue Type" on a space with no queues at all.
                    // Clearing spaceQueues too makes queueOptions read as
                    // empty during that window instead of stale, so the
                    // auto-default effect can't misfire on old data.
                    setSelectedSpaceKey(e.target.value);
                    setForm(f => (f.department ? { ...f, department: '' } : f));
                    setSelectedQueueId('');
                    setSpaceQueues([]);
                    setInfraIssueTypeOther(false);
                  }}
                  className="w-full pl-8 pr-7 py-1.5 bg-white border border-gray-200 rounded-lg text-[12px] appearance-none cursor-pointer hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {spaces.map(s => (
                    <option key={s.key} value={s.key}>{s.name}</option>
                  ))}
                </select>
                <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              </div>
            </div>


            {/* Work type */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">
                Work type <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <div className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
                  <IssueTypeIcon type={form.type || 'task'} size={13} />
                </div>
                <select
                  value={form.type}
                  onChange={e => update('type', e.target.value)}
                  className="w-full pl-8 pr-7 py-1.5 bg-white border border-gray-200 rounded-lg text-[12px] appearance-none cursor-pointer hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {activeWorkTypes.map(t => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
                <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              </div>
            </div>

            {/* Status */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">Status</label>
              <div className="relative">
                <select
                  value={form.statusId}
                  onChange={e => update('statusId', e.target.value)}
                  className="w-full px-3 pr-7 py-1.5 bg-white border border-gray-200 rounded-lg text-[12px] appearance-none cursor-pointer hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {statusOptions.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              </div>
            </div>

            {/* Queue — which department/queue this ticket lands in */}
            {queueOptions.length > 0 && (
              <div className="mb-4">
                <label className="block text-[12px] font-semibold text-gray-500 mb-1">
                  Queue <span className="text-red-500">*</span>
                </label>
                <DeptDropdown
                  value={form.department}
                  onChange={v => update('department', v)}
                  options={queueOptions}
                  error={queueError}
                />
                {queueError && (
                  <div className="flex items-center gap-1.5 mt-1.5">
                    <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                    <p className="text-[12px] text-red-600 font-medium">Queue is required</p>
                  </div>
                )}
              </div>
            )}

            {/* Ticket Category -- every board; required except on IA / SB */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">
                Ticket Category {ticketCategoryRequired && <span className="text-red-500">*</span>}
              </label>
              <div className="relative">
                <select
                  value={form.ticketCategory}
                  onChange={e => update('ticketCategory', e.target.value)}
                  className={`w-full px-3 pr-7 py-1.5 bg-white border rounded-lg text-[12px] appearance-none cursor-pointer hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 ${ticketCategoryRequired && ticketCategoryError ? 'border-red-400' : 'border-gray-200'}`}
                >
                  <option value="">Select category</option>
                  {TICKET_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  {/* Infra-only category, by request -- skipsInfraOptionalFields
                      is the same "department is Infra" check the Infra Issue
                      Type / Project Manager exemptions above already use. */}
                  {skipsInfraOptionalFields && <option value="Daily Task">Daily Task</option>}
                </select>
                <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              </div>
              {ticketCategoryRequired && ticketCategoryError && (
                <div className="flex items-center gap-1.5 mt-1.5">
                  <AlertCircle size={13} className="text-red-500 flex-shrink-0" />
                  <p className="text-[12px] text-red-600 font-medium">Ticket Category is required</p>
                </div>
              )}
            </div>

            {/* Priority */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">Priority</label>
              <PriorityDropdown value={form.priority} onChange={v => update('priority', v)} />
            </div>

            {/* Assignee */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">Assignee</label>
              <div className="relative">
                {selectedAssignee && (
                  <div className="absolute left-2.5 top-1/2 -translate-y-1/2">
                    <div className="w-4 h-4 rounded-full bg-purple-600 flex items-center justify-center text-white text-[7px] font-bold">
                      {getInitials(selectedAssignee.firstName, selectedAssignee.lastName)}
                    </div>
                  </div>
                )}
                <select
                  value={form.assigneeId}
                  onChange={e => update('assigneeId', e.target.value)}
                  className={`w-full ${selectedAssignee ? 'pl-8' : 'pl-3'} pr-7 py-1.5 bg-white border border-gray-200 rounded-lg text-[12px] appearance-none cursor-pointer hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500`}
                >
                  <option value="">Unassigned</option>
                  {user && assigneeOptions.some(m => m.id === user.id) && <option value={user.id}>Assign to me</option>}
                  {assigneeOptions.map(m => (
                    <option key={m.id} value={m.id}>{m.firstName} {m.lastName}</option>
                  ))}
                </select>
                <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              </div>
            </div>

            {/* Reporter */}
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">Reporter</label>
              <div className="flex items-center gap-2 px-2.5 py-1.5 bg-white border border-gray-200 rounded-lg">
                <div className="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center text-white text-[8px] font-bold flex-shrink-0">
                  {getInitials(user?.firstName, user?.lastName)}
                </div>
                <span className="text-[12px] text-gray-700 truncate">{user?.firstName} {user?.lastName}</span>
              </div>
            </div>

            <hr className="my-3 border-gray-200" />

            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-gray-500 mb-1">Due Date</label>
              <input
                type="date"
                value={form.dueDate}
                onChange={e => update('dueDate', e.target.value)}
                className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-[12px] bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
        </div>

        {/* ── Footer ── */}
        <div className="flex items-center justify-end px-6 py-3.5 border-t border-gray-200 bg-white rounded-b-xl">
          <div className="flex items-center gap-2">
            {confirmDiscard && !postCreateWarning && (
              <span className="flex items-center gap-2 text-[13px] mr-2">
                <span className="text-gray-700">Discard this ticket?</span>
                <button type="button" onClick={onClose} className="font-semibold text-red-600 hover:underline">Yes</button>
                <button type="button" onClick={() => setConfirmDiscard(false)} className="text-gray-500 hover:underline">No</button>
              </span>
            )}
            {!postCreateWarning && (
              <button
                type="button"
                onClick={requestClose}
                className="px-4 py-1.5 text-[13px] font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
            )}
            <button
              onClick={handleSubmit}
              disabled={loading || uploading}
              title={uploading ? 'Waiting for attachments to finish uploading…' : undefined}
              className="px-6 py-1.5 text-[13px] font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {postCreateWarning ? 'Continue' : loading ? 'Creating…' : uploading ? 'Uploading…' : 'Create'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
