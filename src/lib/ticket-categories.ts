// Ticket Category -- what kind of problem the ticket is about. Every board;
// set on Create Issue and editable on the ticket page. Shared by the client
// pages and the server (sanity-sla.ts), so keep this file free of imports.
export const TICKET_CATEGORIES = [
  'Conflict & Retry Handling',
  'Stuck / In-Progress Status',
  'Data / Content Missing',
  'Server & Job Management',
  'Permissions & User Mapping',
  'Delta Migration, Comparison & Validation',
  'Reports & CSV Export',
  'Shared Links Migration',
  'User Missing / Not Syncing',
  'UI & Reporting Issues',
  'Customization & Feature Enhancements',
  // Sanity testing round -- gets its own Sanity SLA clocks (Overall / QA,
  // plus Dev / QA re-test on its bug subtasks) instead of the queue's normal
  // SLA policies. See src/lib/sanity-sla.ts and isSanityCategory below.
  'Sanity Testing',
  'Hyperlinks Migration',
  'Permanent Fixes & Code Enhancements',
  'Moving Issues',
  'Picking Issues',
  'Migration Status Updates',
  'Issue Closure & Invite Members',
  'Version Release & Retry Management',
  'Calander Issues',
  'Pause Migration',
  'Tomcat Instance Creation & Configuration',
  'Drive Changes',
  'Email & Attachment Migration',
];

// Category names (lower-case) that mean "this is a Sanity ticket". "Sanity"
// was the option's name until it became "Sanity Testing"; older tickets
// still carry it and keep their Sanity clocks.
export const SANITY_CATEGORY_NAMES = ['sanity', 'sanity testing'];

export function isSanityCategory(cat: unknown): boolean {
  return SANITY_CATEGORY_NAMES.includes(String(cat ?? '').trim().toLowerCase());
}

// SQL version of isSanityCategory for a ticketCategory column expression.
export const sanityCategorySql = (col: string) =>
  `LOWER(TRIM(COALESCE(${col}, ''))) IN (${SANITY_CATEGORY_NAMES.map((n) => `'${n}'`).join(', ')})`;
