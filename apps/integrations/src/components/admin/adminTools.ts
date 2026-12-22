// Single source of truth for the admin tool directory. The /admin dashboard
// cards and the AdminNav menu both render from this list, filtered per user
// to the pages granted to them in the staff table (managed from /admin/users).
// Every page is an explicit grant, for admins too: the admin flag unlocks the
// manage side of the pages a person holds, never a page by itself.

import { BOARDS_CALENDAR_HREF, BOARDS_HREF, isBoardGrantKey } from '@/lib/boards/types';
import { ALL_GOALS_HREF, ALL_TASKS_HREF, GOALS_HREF } from '@/lib/goals/types';

export { BOARD_GRANT_PREFIX, boardGrantKey, isBoardGrantKey } from '@/lib/boards/types';
export { ALL_GOALS_HREF, ALL_TASKS_HREF, BOARDS_CALENDAR_HREF, BOARDS_HREF, GOALS_HREF };

export type AdminToolSection =
  | 'shift'
  | 'team'
  | 'marketing'
  | 'community'
  | 'admin'
  | 'monitoring';

export interface AdminTool {
  href: string;
  title: string;
  /** Short label used in the top nav where space is tight. */
  navLabel: string;
  description: string;
  section: AdminToolSection;
  /**
   * Other names people call this tool, for the global search (cmd+K). The
   * title and description already match; list the words that don't appear in
   * either — "cold plunge" for the water log, say.
   */
  keywords?: string[];
}

// Display order of the sections on the /admin dashboard, in the nav menu, on
// /admin/users and in Settings' page visibility. Within a section, tools keep
// their order in ADMIN_TOOLS below. The pages someone uses during a shift come
// first, then running the team, then growth, then the back office:
//
//   shift      — what the person on the floor opens during a session
//   team       — the schedule, the work, and the agent that helps with both
//   marketing  — email, campaigns, and everything guests see from us
//   community  — partners and referrals
//   admin      — people and app-wide settings (the biggest grants)
//   monitoring — checks and logs that run behind the scenes
//
// A new page goes in the section of the people who will open it most, and
// in that section's order by how often they will.
export const ADMIN_TOOL_SECTIONS: { key: AdminToolSection; label: string }[] = [
  { key: 'shift', label: 'On Shift' },
  { key: 'team', label: 'Team & Planning' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'community', label: 'Community + Collaborations' },
  { key: 'admin', label: 'Admin' },
  { key: 'monitoring', label: 'Monitoring' },
];

// Shift Notes is a normal grantable page. Access to the page is not access to
// the log: only admins read everyone's notes, everyone else reads their own.
export const SHIFT_NOTES_HREF = '/admin/shift-notes';

// Pyre Agent's page; whoever may open it also gets the chat dock on every page.
export const ASK_HREF = '/admin/ask';

// Pages every dashboard user gets, whatever their grants: the inbox the
// header bell opens, and the messages the admins write to the team. Not
// tools — they are never offered as checkboxes on /admin/users, never
// pinnable, and never cards on the dashboard; the nav lists them at the top.
export interface StaffPage {
  href: string;
  title: string;
  keywords: string[];
}

export const MESSAGES_HREF = '/admin/messages';
export const NOTIFICATIONS_HREF = '/admin/notifications';
/** The inbox with its Preferences panel open (NotificationsInbox reads the hash). */
export const NOTIFICATION_PREFS_HASH = '#notification-prefs';
export const NOTIFICATION_PREFS_HREF = `${NOTIFICATIONS_HREF}${NOTIFICATION_PREFS_HASH}`;
/** Your own sign-in methods (password, passkeys). Linked from your email in the nav. */
export const ACCOUNT_HREF = '/admin/account';

export const STAFF_PAGES: StaffPage[] = [
  {
    href: MESSAGES_HREF,
    title: 'Messages',
    keywords: ['announcements', 'from admin', 'team', 'thread', 'inbox'],
  },
  {
    href: NOTIFICATIONS_HREF,
    title: 'Notifications',
    keywords: ['inbox', 'alerts', 'bell', 'unread'],
  },
];

function isStaffPagePath(pathname: string): boolean {
  return STAFF_PAGES.some((page) => pathname === page.href || pathname.startsWith(`${page.href}/`));
}

// The pages that used to be admin-only. They are grantable like any other
// tool now — every page, these included, is ticked per person on
// /admin/users — but they hand out the most, so they sit in their own
// section and are worth a second look before ticking.

// The business numbers: revenue, labor and operating costs, profit, attendance
// and members, the most sensitive figures in the building. Not a page: Pyre
// Agent reads them for whoever holds this (lib/pyre-agent/reads/business), and
// Settings shows them the operating costs. Ticked under Pyre Agent on
// /admin/users. The key is the address of the page that used to show the
// numbers, so everyone who held that page still holds this.
export const BUSINESS_DATA = '/admin/business';

export function hasBusinessData(access: PageAccess): boolean {
  return access.pages.includes(BUSINESS_DATA);
}

// Whoever holds People can grant anything, themselves included — admin and
// every other page.
export const USERS_HREF = '/admin/users';
export const USERS_TOOL: AdminTool = {
  href: USERS_HREF,
  title: 'People',
  navLabel: 'People',
  description:
    'Everyone at Pyre: dashboard access and permissions, founders, and who is available to schedule.',
  section: 'admin',
  keywords: ['users', 'staff', 'roster', 'permissions', 'access'],
};

// What the suggestion agent proposes, to edit and approve or dismiss.
export const SUGGESTIONS_HREF = '/admin/suggestions';
export const SUGGESTIONS_TOOL: AdminTool = {
  href: SUGGESTIONS_HREF,
  title: 'Suggestions',
  navLabel: 'Suggestions',
  description:
    'Tasks, task comments, SOP edits, hours corrections, inventory counts and new inventory items the agent proposes from shift notes — edit and approve or dismiss each one, or a whole inventory update at once.',
  section: 'team',
  keywords: ['agent', 'ai', 'proposals', 'approve', 'review', 'inbox', 'inventory'],
};

// Posts, menus, signs and cards, made and exported in the dashboard (lib/social).
export { SOCIAL_HREF } from '@/lib/social/href';

// Settings change what the whole app does.
export const SETTINGS_TOOL: AdminTool = {
  href: '/admin/settings',
  title: 'Settings',
  navLabel: 'Settings',
  description:
    'Turn features on and off and adjust how they behave, without changing environment variables or redeploying.',
  section: 'admin',
  keywords: [
    'features',
    'toggles',
    'flags',
    'configuration',
    'preferences',
    'operating costs',
    'rent',
  ],
};

// Email to customers: one tool in the menu, with a view for each part of it.
// They keep the addresses and grants they had as separate pages, because a
// person can be given one view and not the others: a grant for the tool opens
// them all, a grant for a view opens that one (canViewPage). Segments are part
// of the subscriber list and have no grant of their own. /admin/emails itself
// goes to the first view the person may open.
export const EMAILS_HREF = '/admin/emails';
export const NEWSLETTERS_HREF = '/admin/newsletters';
export const JOURNEYS_HREF = '/admin/journeys';
export const EMAIL_TEMPLATES_HREF = '/admin/email-templates';
export const SUBSCRIBERS_HREF = '/admin/subscribers';
export const SEGMENTS_HREF = '/admin/segments';
export const EMAIL_PERFORMANCE_HREF = '/admin/email';

export const EMAIL_VIEWS = [
  {
    href: NEWSLETTERS_HREF,
    title: 'Newsletters',
    hint: 'Write newsletters, preview them and send a test. Sending one to the list takes an admin.',
    keywords: ['mailing list', 'mailchimp', 'monthly', 'broadcast', 'issue'],
  },
  {
    href: JOURNEYS_HREF,
    title: 'Journeys',
    hint: 'Automated email sequences: build each step, turn them on and off, see who is in them.',
    keywords: ['drip', 'sequence', 'automation', 'follow-up', 'win-back', 'intro'],
  },
  {
    href: EMAIL_TEMPLATES_HREF,
    title: 'Templates',
    hint: 'The words of our automatic emails, which ones send to everyone, the test whitelist, and test sends.',
    keywords: ['email templates', 'transactional', 'confirmation', 'live', 'gated', 'whitelist'],
  },
  {
    href: SUBSCRIBERS_HREF,
    title: 'Subscribers',
    hint: 'Everyone on the mailing list by name and email, who unsubscribed, and segments. Admins with Newsletters have this already.',
    keywords: ['mailing list', 'unsubscribed', 'opt out', 'bounced', 'contacts'],
  },
  {
    href: SEGMENTS_HREF,
    title: 'Segments',
    hint: 'Parts of the mailing list to send a newsletter to.',
    keywords: ['audience', 'momence tags', 'mailing list', 'groups'],
  },
  {
    href: EMAIL_PERFORMANCE_HREF,
    title: 'Performance',
    hint: 'What was sent, delivered, opened and clicked, and what failed.',
    keywords: ['email performance', 'deliverability', 'sends', 'errors', 'clicks', 'opens'],
  },
] as const;

/** The views someone can be given on their own. Segments come with Subscribers. */
export const EMAIL_VIEW_GRANTS = EMAIL_VIEWS.filter((view) => view.href !== SEGMENTS_HREF);

export const isEmailView = (href: string): boolean =>
  EMAIL_VIEWS.some((view) => view.href === href);

/** The tool a pathname belongs to in the menu: a view of Emails is Emails. */
export function menuPath(pathname: string): string {
  return EMAIL_VIEWS.some(({ href }) => pathname === href || pathname.startsWith(`${href}/`))
    ? EMAILS_HREF
    : pathname;
}

const EMAILS_TOOL: AdminTool = {
  href: EMAILS_HREF,
  title: 'Emails',
  navLabel: 'Emails',
  description:
    'Newsletters, automated journeys, email templates, the mailing list and segments of it, and how our emails perform.',
  section: 'marketing',
  keywords: [
    'email',
    'newsletters',
    'journeys',
    'templates',
    'subscribers',
    'mailing list',
    'mailchimp',
  ],
};

// Every page on the dashboard, each one granted per person on /admin/users.
export const ADMIN_TOOLS: AdminTool[] = [
  {
    href: '/admin/guests',
    title: 'Guests',
    navLabel: 'Guests',
    keywords: [
      'customers',
      'members',
      'preferences',
      'regulars',
      'roster',
      "who's coming",
      'notes',
      'scents',
      'plunge',
    ],
    description:
      'Check guests in and out, see how much of their session is left, and which check-ins are due. Guest profiles (preferences, notes, who is booked) live here too when switched on in Settings.',
    section: 'shift',
  },
  {
    href: '/admin/water',
    title: 'Cold Tub Water Log',
    navLabel: 'Water',
    description:
      'Log tub test results and chemical doses, with chart-based dosing recommendations.',
    section: 'shift',
    keywords: ['cold plunge', 'plunge', 'logs', 'water tests', 'chemistry', 'chlorine', 'ph'],
  },
  {
    href: SHIFT_NOTES_HREF,
    title: 'Shift Notes',
    navLabel: 'Shift Notes',
    keywords: ['handoff', 'log', 'journal'],
    description:
      'A running log of feedback, issues, and anything else worth noting — add a note the moment something comes up, with photos or video if they help. Admins read every note; everyone else reads their own.',
    section: 'shift',
  },
  {
    href: '/admin/sops',
    title: 'SOPs',
    navLabel: 'SOPs',
    description:
      'Standard operating procedures — markdown checklists and guides with per-document access levels and full version history.',
    section: 'shift',
    keywords: ['procedures', 'checklists', 'guides', 'docs', 'library'],
  },
  {
    href: '/admin/inventory',
    title: 'Inventory',
    navLabel: 'Inventory',
    description:
      'Operational supplies by storage area: log what you use, receive, or waste, and see stock over time.',
    section: 'shift',
    keywords: [
      'supplies',
      'stock',
      'towels',
      'cleaning',
      'reorder',
      'restock',
      'count',
      'shrinkage',
    ],
  },
  {
    href: '/admin/incidents',
    title: 'Incident Reports',
    navLabel: 'Incidents',
    keywords: ['injury', 'accident', 'near miss', 'slip', 'burn', 'safety'],
    description:
      'Report a slip, burn, or near miss from your phone, and the log of everything that has happened — with photos, follow-up, and a full audit trail.',
    section: 'shift',
  },
  {
    href: '/admin/lost-found',
    title: 'Lost & Found',
    navLabel: 'Lost & Found',
    keywords: ['lost', 'found', 'left behind', 'missing', 'belongings', 'bin', 'furbish'],
    description:
      'Photograph what a guest left behind, ask the people who were here whether it is theirs, and hand it back — or send it to Furbish Thrift after 30 days.',
    section: 'shift',
  },
  {
    href: '/admin/schedule',
    title: 'Staff Schedule',
    navLabel: 'Schedule',
    description:
      'Weekly shift board with coverage status, availability-aware assignment, time off, and hours.',
    section: 'team',
    keywords: ['shifts', 'roster', 'week', 'who is working'],
  },
  {
    href: BOARDS_HREF,
    title: 'Goals & Boards',
    navLabel: 'Goals & Boards',
    description: 'What we are trying to achieve and the work that gets us there.',
    section: 'team',
    keywords: [
      'trello',
      'okr',
      'kpi',
      'roadmap',
      'priorities',
      'tasks',
      'all tasks',
      'todo',
      'objectives',
      'targets',
      'goals',
      'kanban',
      'pipeline',
      'leads',
      'rentals',
      'group bookings',
      'enquiries',
      'cards',
      'columns',
    ],
  },
  {
    href: ASK_HREF,
    title: 'Pyre Agent',
    navLabel: 'Pyre Agent',
    keywords: [
      'assistant',
      'knowledge',
      'help',
      'ai',
      'ask',
      'question',
      'agent',
      'status',
      'goals',
    ],
    description:
      'Ask Pyre Agent anything about how we run the sauna, your shifts, what is in stock, or where our goals stand. It answers from the SOPs, logs, schedule, inventory, and boards you can see, with links to its sources, and proposes board and inventory changes for you to apply.',
    section: 'team',
  },
  {
    href: '/admin/schedule-lint',
    title: 'Schedule Lint',
    navLabel: 'Lint',
    description:
      'The checks run against the Momence schedule: special-event overlaps, untagged sessions, drafts, duplicates, capacities, opening hours. Tune them, add your own, preview what they catch.',
    section: 'monitoring',
    keywords: [
      'momence',
      'schedule check',
      'special events',
      'overlap',
      'conflicts',
      'open hours',
      'rules',
      'lint',
    ],
  },
  EMAILS_TOOL,
  {
    href: '/admin/campaigns',
    title: 'Campaigns',
    navLabel: 'Campaigns',
    description:
      'Create a campaign, set the goals it is meant to hit, generate consistently tagged links and QR codes for every placement, and read clicks, signups, bookings, and purchases against those goals.',
    section: 'marketing',
    keywords: [
      'utm',
      'utm assist',
      'links',
      'short link',
      'qr',
      'tracking',
      'instagram',
      'newsletter',
      'performance',
      'goal',
      'goals',
      'target',
    ],
  },
  {
    href: '/admin/social',
    title: 'Social & Print',
    navLabel: 'Social',
    description:
      'Make Instagram posts, menus, signs, and cards with AI, see them at every size, and download PNG or JPG files.',
    section: 'marketing',
    keywords: [
      'instagram',
      'posts',
      'stories',
      'carousel',
      'menus',
      'cards',
      'gift card',
      'voucher',
      'sign',
      'print',
      'flyer',
      'graphics',
      'design',
      'template',
    ],
  },
  {
    href: '/admin/partners',
    title: 'Partner Discounts',
    navLabel: 'Partners',
    description:
      'Partner registry, verifier contacts, discount levers, and the membership verification queue.',
    section: 'community',
  },
  {
    href: '/admin/referrals',
    title: 'Referrals',
    navLabel: 'Referrals',
    description:
      'Referrer codes for members and partners, the redemption queue, reward ledger, and discount tiers.',
    section: 'community',
  },
  {
    href: '/admin/webhooks',
    title: 'Webhook Executions',
    navLabel: 'Webhooks',
    description: 'Inspect recent webhook events, payloads, traces, and failures.',
    section: 'monitoring',
  },
  SUGGESTIONS_TOOL,
  USERS_TOOL,
  SETTINGS_TOOL,
];

/** The isAdmin/pages half of DashboardAccess (kept client-bundle-safe here). */
export interface PageAccess {
  isAdmin: boolean;
  pages: string[];
}

// The manage side of a page: its capability key, or being an admin who holds
// the page. Admin is manage-everything only inside the pages it was granted —
// an admin without the schedule page can't edit shifts either.
function holdsManage(access: PageAccess, page: string, key: string): boolean {
  return access.pages.includes(key) || (access.isAdmin && access.pages.includes(page));
}

// Capability key stored in the same `pages` array as the tool hrefs. A plain
// '/admin/schedule' grant is employee-level: view the board/calendar/hours
// and manage only your own time off. This key (or admin) unlocks the manage
// side — shift/assignment editing, Momence sync, AI drafts, staff emails on
// the board, and everyone's time off. The roster itself (who exists, founder,
// available to schedule) is edited on the admin-only /admin/users page.
export const SCHEDULE_MANAGE = 'schedule:manage';

export function hasScheduleManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/schedule', SCHEDULE_MANAGE);
}

// Read-only views on the schedule's back office, each its own grant so they
// can be handed out without the manage side — an accountant gets the
// timesheet, not the power to move shifts. Each implies view access to the
// schedule page; admins holding the schedule page have both.
//
//   schedule:timesheet — everyone's hours, stipends, pay rates, and labor
//                        cost on the Timesheet (a plain grant shows only
//                        your own hours; schedule:manage shows everyone's
//                        hours but no pay).
//   schedule:changes   — the Change Log tab: every schedule edit and who
//                        made it.
export const SCHEDULE_TIMESHEET = 'schedule:timesheet';
export const SCHEDULE_CHANGES = 'schedule:changes';

export function hasScheduleTimesheet(access: PageAccess): boolean {
  return holdsManage(access, '/admin/schedule', SCHEDULE_TIMESHEET);
}

export function hasScheduleChanges(access: PageAccess): boolean {
  return holdsManage(access, '/admin/schedule', SCHEDULE_CHANGES);
}

// Same split for partners: a plain '/admin/partners' grant is read-only —
// browse the registry and the verification queue. This key (or admin) unlocks
// editing partners and acting on requests (confirm/deny/resend/revoke), all of
// which either email a third party or change someone's Momence tags.
export const PARTNERS_MANAGE = 'partners:manage';

export function hasPartnersManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/partners', PARTNERS_MANAGE);
}

// Same split for referrals: a plain '/admin/referrals' grant is read-only.
// This key (or admin) unlocks creating/editing referrers and tiers and
// revoking redemptions/rewards — all of which change Momence tags.
export const REFERRALS_MANAGE = 'referrals:manage';

export function hasReferralsManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/referrals', REFERRALS_MANAGE);
}

// Same split for incidents, and the most consequential of the four. A plain
// '/admin/incidents' grant is reporter-level: file a report, and read back
// the ones you were part of — because incident reports carry guest names,
// contact details, and injury descriptions, and a bathhouse attendant needs
// to file one, not to browse everyone else's. This key (or admin) unlocks the
// whole log: reviewing, editing, resolving, and the trends every report rolls
// up into.
export const INCIDENTS_MANAGE = 'incidents:manage';

export function hasIncidentsManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/incidents', INCIDENTS_MANAGE);
}

// Same split for lost and found. A plain '/admin/lost-found' grant is the
// floor level: log what you found, browse the log, and hand something back to
// the person standing at the desk — all of which is the job of whoever is on
// shift. This key (or admin) unlocks the two acts that reach outside the
// building: emailing guests to ask whether an item is theirs, and recording
// that a bag of unclaimed things went to Furbish.
export const LOST_FOUND_MANAGE = 'lost-found:manage';

export function hasLostFoundManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/lost-found', LOST_FOUND_MANAGE);
}

// Same split for guest profiles. A plain '/admin/guests' grant is the working
// level: look a guest up, read and write their preferences and notes, and
// see who is booked into today's sessions — all of which is the job of
// whoever is greeting people at the door. This key (or admin) unlocks the
// question list itself: adding, renaming, re-ordering, and retiring the
// fields every profile is built from.
export const GUESTS_MANAGE = 'guests:manage';

export function hasGuestsManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/guests', GUESTS_MANAGE);
}

// Same split for inventory. A plain '/admin/inventory' grant is the counting
// level: browse the list and set how many are in stock, which records who
// counted and when. This key (or admin) unlocks configuring the list: adding
// and deleting items and editing everything else about them — category,
// re-order level, count schedule, cost, vendor, and how to order.
export const INVENTORY_MANAGE = 'inventory:manage';

export function hasInventoryManage(access: PageAccess): boolean {
  return holdsManage(access, '/admin/inventory', INVENTORY_MANAGE);
}

/** Capabilities that imply view access to the page they belong to. */
export const CAPABILITIES_BY_PAGE: Record<string, string[]> = {
  '/admin/schedule': [SCHEDULE_MANAGE, SCHEDULE_TIMESHEET, SCHEDULE_CHANGES],
  '/admin/partners': [PARTNERS_MANAGE],
  '/admin/referrals': [REFERRALS_MANAGE],
  '/admin/incidents': [INCIDENTS_MANAGE],
  '/admin/lost-found': [LOST_FOUND_MANAGE],
  '/admin/guests': [GUESTS_MANAGE],
  '/admin/inventory': [INVENTORY_MANAGE],
};

// Grants that used to be issued under a page this tool replaced. A staff row
// still holding the old href keeps working (pages, APIs, nav, and search) —
// the /admin/users checkbox list derives from ADMIN_TOOLS, so the old grant
// stops being offered without anyone losing access.
const LEGACY_PAGE_GRANTS: Record<string, string[]> = {
  '/admin/campaigns': ['/admin/utm-assist'],
  // Goals and Boards were two pages; a row granted the Goals page holds the
  // merged tool (lib/boards/access honours the same grant for management).
  [BOARDS_HREF]: [GOALS_HREF],
};

/** Whether this user may view `href` — a direct grant, a legacy grant for a
 * page this one replaced, or the manage capability that implies it. Being an
 * admin is not one of them: admins hold their pages like everyone else. */
export function canViewPage(access: PageAccess, href: string): boolean {
  if (STAFF_PAGES.some((page) => page.href === href)) return true;
  if (access.pages.includes(href)) return true;
  // A single-board grant ('board:rentals') opens the Boards tool, and with it
  // /admin/boards/* — which is safe because each board page checks its own
  // slug against the grant (lib/boards/access). Without this the community
  // manager would hold a board they could not navigate to.
  if (href === BOARDS_HREF && access.pages.some(isBoardGrantKey)) return true;
  if (href === SEGMENTS_HREF) return canViewPage(access, SUBSCRIBERS_HREF);
  if (isEmailView(href)) {
    // The list of names and addresses is the manage side of Newsletters.
    return (
      access.pages.includes(EMAILS_HREF) ||
      (href === SUBSCRIBERS_HREF && access.isAdmin && access.pages.includes(NEWSLETTERS_HREF))
    );
  }
  if (href === EMAILS_HREF) return access.pages.some(isEmailView);
  if (LEGACY_PAGE_GRANTS[href]?.some((legacy) => access.pages.includes(legacy))) return true;
  return (CAPABILITIES_BY_PAGE[href] ?? []).some((key) => access.pages.includes(key));
}

/** The tools this user's nav and directory cards should show. */
export function toolsForAccess(access: PageAccess): AdminTool[] {
  return ADMIN_TOOLS.filter((tool) => canViewPage(access, tool.href));
}

/** Tools admins can hide from shared listings. Settings must remain reachable. */
export const HIDEABLE_TOOLS = ADMIN_TOOLS.filter((tool) => tool.href !== SETTINGS_TOOL.href);

/** Visibility is independent of authorization: direct links keep working. */
export function visibleTools(tools: AdminTool[], hiddenHrefs: readonly string[]): AdminTool[] {
  const hidden = new Set(hiddenHrefs);
  return tools.filter((tool) => tool.href === SETTINGS_TOOL.href || !hidden.has(tool.href));
}

/** Whether this user may view the admin page at `pathname`. */
export function canViewPath(access: PageAccess, pathname: string): boolean {
  // The /admin directory itself is fine for anyone with access — it only
  // shows the cards they hold.
  if (pathname === '/admin' || pathname === '/admin/') return true;
  if (isStaffPagePath(pathname)) return true;
  if (pathname === ACCOUNT_HREF) return true;
  const view = EMAIL_VIEWS.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`));
  if (view) return canViewPage(access, view.href);
  return ADMIN_TOOLS.some(
    (tool) =>
      canViewPage(access, tool.href) &&
      (pathname === tool.href || pathname.startsWith(`${tool.href}/`))
  );
}

/**
 * A page the global search (cmd+K) can open. Tools and their sub-pages share
 * this shape; `hint` says where the page lives (its section, or its parent
 * tool) so a sub-page named "Hours" reads as the schedule's hours.
 */
export interface SearchPage {
  href: string;
  title: string;
  hint: string;
  /** The tool's description (top-level pages only) — matched, never shown. */
  description?: string;
  keywords: string[];
}

interface AdminSubpage {
  href: string;
  title: string;
  /** The tool href this page lives under; viewing the tool is viewing this. */
  parent: string;
  keywords?: string[];
  /**
   * Sub-pages that need more than the tool's view grant (a capability, or
   * admin); their pages self-check, and the search hides them unless this
   * passes.
   */
  canView?: (access: PageAccess) => boolean;
}

const adminOnly = (access: PageAccess) => access.isAdmin;

// Pages nested under a tool. They inherit the tool's view grant (AdminLayout's
// prefix rule), except the ones with canView, whose pages redirect the rest.
const ADMIN_SUBPAGES: AdminSubpage[] = [
  ...EMAIL_VIEWS.map((view) => ({
    href: view.href,
    title: view.title,
    parent: EMAILS_HREF,
    keywords: [...view.keywords],
    canView: (access: PageAccess) => canViewPage(access, view.href),
  })),
  { href: '/admin/schedule/calendar', title: 'Calendar', parent: '/admin/schedule' },
  {
    href: '/admin/schedule/timesheet',
    title: 'Timesheet',
    parent: '/admin/schedule',
    keywords: ['pay', 'hours', 'hours worked', 'payroll'],
  },
  {
    href: '/admin/schedule/availability',
    title: 'Availability',
    parent: '/admin/schedule',
    keywords: [
      'time off',
      'vacation',
      'pto',
      'unavailable',
      'shift preferences',
      'shifts per week',
    ],
  },
  {
    href: '/admin/schedule/find-a-time',
    title: 'Find a Time',
    parent: '/admin/schedule',
    keywords: ['everyone available', 'group shift', 'common availability'],
  },
  {
    href: '/admin/schedule/settings',
    title: 'Schedule Settings',
    parent: '/admin/schedule',
    keywords: [
      'opening hours',
      'core hours',
      'shift slots',
      'closed',
      'closure',
      'holiday',
      'duties',
      'sop',
      'roles',
      'setup',
      'breakdown',
      'host',
      'people needed',
      'default people needed',
      'payday',
      'pay schedule',
      'set in stone',
      'locked',
      'standing instructions',
      'ai drafter',
      'shift requests',
      'sub requests',
    ],
    canView: hasScheduleManage,
  },
  {
    href: '/admin/schedule/changes',
    title: 'Schedule Changes',
    parent: '/admin/schedule',
    keywords: ['audit', 'history', 'log'],
    canView: hasScheduleChanges,
  },
  {
    href: '/admin/sops/runs',
    title: 'Checklist Runs',
    parent: '/admin/sops',
    keywords: ['completed', 'history', 'who ran'],
  },
  {
    href: '/admin/incidents/new',
    title: 'Report an Incident',
    parent: '/admin/incidents',
    keywords: ['file', 'new incident', 'injury', 'accident'],
  },
  {
    href: '/admin/lost-found/new',
    title: 'Log a Found Item',
    parent: '/admin/lost-found',
    keywords: ['new', 'found something', 'left behind'],
  },
  {
    href: '/admin/campaigns/new',
    title: 'New Campaign',
    parent: '/admin/campaigns',
    keywords: ['utm', 'link', 'create', 'event', 'sale', 'goal'],
  },
  {
    href: '/admin/campaigns/performance',
    title: 'Campaign Performance',
    parent: '/admin/campaigns',
    keywords: ['report', 'clicks', 'bookings', 'posthog', 'attribution'],
  },
  {
    href: '/admin/campaigns/shortlinks',
    title: 'Short Links',
    parent: '/admin/campaigns',
    keywords: ['short link', 'shortlink', 'url', 'redirect', 'alias', 'qr', 'pyresauna.com/s'],
  },
  {
    href: '/admin/guests/sessions',
    title: "Who's Coming",
    parent: '/admin/guests',
    keywords: ['roster', 'today', 'sessions', 'attendees', 'booked', 'check in'],
  },
  {
    href: '/admin/guests/check-ins',
    title: 'Check Ins',
    parent: '/admin/guests',
    keywords: ['check in', 'checked in', 'timer', '15 minute warning', 'time left', 'progress'],
  },
  {
    href: '/admin/water/plunges',
    title: 'Plunge Setup',
    parent: '/admin/water',
    keywords: ['tubs', 'gallons', 'volume', 'add plunge', 'configure'],
    canView: adminOnly,
  },
  {
    href: '/admin/guests/fields',
    title: 'Profile Fields',
    parent: '/admin/guests',
    keywords: ['questions', 'preferences', 'configure', 'options'],
    canView: hasGuestsManage,
  },
  {
    href: ALL_TASKS_HREF,
    title: 'All tasks',
    parent: BOARDS_HREF,
    keywords: ['in flight', 'overdue', 'todo', 'due this week', 'my tasks', 'who is on what'],
  },
  {
    href: ALL_GOALS_HREF,
    title: 'All goals',
    parent: BOARDS_HREF,
    keywords: ['goals overview', 'kpi', 'okr', 'status', 'pace', 'where we stand', 'progress'],
  },
  {
    href: BOARDS_CALENDAR_HREF,
    title: 'Calendar',
    parent: BOARDS_HREF,
    keywords: [
      'month',
      'calendar',
      'when',
      'upcoming',
      'rental date',
      'due dates',
      'target date',
      'what is happening',
    ],
  },
  {
    href: '/admin/boards/goals',
    title: 'Task board',
    parent: BOARDS_HREF,
    keywords: ['kanban', 'to do', 'in progress', 'done', 'cards', 'goals'],
  },
  {
    href: '/admin/ask/routines',
    title: 'Routines',
    parent: '/admin/ask',
    keywords: ['schedule', 'recurring', 'weekly', 'summary', 'report', 'automation', 'routine'],
  },
  {
    href: '/admin/ask/artifacts',
    title: 'Artifacts',
    parent: '/admin/ask',
    keywords: ['dashboard', 'document', 'report', 'plan', 'saved', 'shared', 'artifact'],
  },
  {
    href: '/admin/ask/settings',
    title: 'Pyre Agent Settings',
    parent: '/admin/ask',
    keywords: [
      'voice',
      'speech',
      'sound',
      'accent',
      'read aloud',
      'preferences',
      'memory',
      'memories',
      'remember',
      'approvals',
    ],
  },
  {
    href: '/admin/ask/log',
    title: 'Question Log',
    parent: '/admin/ask',
    keywords: ['audit', 'history', 'assistant'],
    canView: adminOnly,
  },
];

/**
 * Every page this user may open, as the global search lists them: the tools
 * they hold (already filtered by toolsForAccess), the dashboard itself, and
 * the sub-pages under those tools.
 */
export function searchablePages(tools: AdminTool[], access: PageAccess): SearchPage[] {
  const sectionLabel = new Map(ADMIN_TOOL_SECTIONS.map((s) => [s.key, s.label]));
  const byHref = new Map(tools.map((tool) => [tool.href, tool]));
  const pages: SearchPage[] = [
    { href: '/admin', title: 'Home', hint: 'Dashboard', keywords: ['dashboard', 'index', 'tools'] },
    ...STAFF_PAGES.map((page) => ({
      href: page.href,
      title: page.title,
      hint: 'Everyone',
      keywords: page.keywords,
    })),
    ...tools.map((tool) => ({
      href: tool.href,
      title: tool.title,
      hint: sectionLabel.get(tool.section) ?? '',
      description: tool.description,
      keywords: [tool.navLabel, ...(tool.keywords ?? [])],
    })),
  ];
  for (const sub of ADMIN_SUBPAGES) {
    const parent = byHref.get(sub.parent);
    if (!parent) continue;
    if (sub.canView && !sub.canView(access)) continue;
    pages.push({
      href: sub.href,
      title: sub.title,
      hint: parent.title,
      keywords: sub.keywords ?? [],
    });
  }
  return pages;
}

/**
 * Whether this user would land on the page at `pathname`, not on a redirect:
 * canViewPath, minus the sub-pages that ask for more than their tool's view
 * grant (a capability, or admin). For anything that sends a person somewhere
 * on their behalf, such as Pyre Agent opening a page.
 */
export function canOpenPath(access: PageAccess, pathname: string): boolean {
  if (!canViewPath(access, pathname)) return false;
  const sub = ADMIN_SUBPAGES.find(
    (page) => pathname === page.href || pathname.startsWith(`${page.href}/`)
  );
  return !sub?.canView || sub.canView(access);
}
