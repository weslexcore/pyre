// Pyre Agent showing someone a page of the dashboard: "show me next week's
// schedule", "take me to the inventory", "open the closing checklist". The
// agent names an address under /admin (one a tool returned, or one from the
// directory here); this decides whether the person in the conversation may
// open it, and the chat they are in then takes them there (SopAsk, through
// lib/pyre-agent/open-page). Nothing is opened for anyone else, and nothing
// outside the dashboard is ever opened.
//
// The directory is the one the global search lists (adminTools
// searchablePages): the pages this person holds, and their sub-pages. Pages
// whose address can point at one thing on them (a week, a shift, a note, a
// task, an item) say how, and any address can ask for words on the page to
// be scrolled to and highlighted (?mark=, lib/client/markText).
//
// Pure: the caller resolves the person's access (/api/agent/pyre).

import {
  BOARDS_HREF,
  canOpenPath,
  hasScheduleManage,
  NOTIFICATIONS_HREF,
  type PageAccess,
  SHIFT_NOTES_HREF,
  searchablePages,
  toolsForAccess,
} from '@/components/admin/adminTools';
import { MARK_PARAM, marksOf } from '@/lib/client/markText';
import { ALL_GOALS_HREF } from '@/lib/goals/types';
import { INVENTORY_ORDERS_HREF } from '@/lib/inventory/orders';
import { INVENTORY_HREF } from '@/lib/inventory/types';

/** One page the agent may open for this person. */
export interface AgentPage {
  url: string;
  title: string;
  /** Where it lives: its section, or the tool it is a sub-page of. */
  under: string;
  about?: string;
  /** How its address points at one view or one thing on it, when it can. */
  views?: string;
}

const SCHEDULE_HREF = '/admin/schedule';
const LOST_FOUND_HREF = '/admin/lost-found';

/** The schedule board's deep links (ScheduleBoard readLink). */
function scheduleViews(access: PageAccess): string {
  const everyone =
    '?view=week&date=YYYY-MM-DD opens the week holding that date, and &shift=<shiftId> after it scrolls to that shift and rings it; ?view=month&month=YYYY-MM a month; ?view=set the schedule that is set in stone (where it opens by default). On any of those, &mine=1 shows only their own shifts.';
  return hasScheduleManage(access)
    ? `${everyone} For this person, who manages the schedule: &people=<names, comma-separated> on the week, month or set view shows only those people's shifts (first names or full names, e.g. &people=Sam,Casey+Lee); ?view=uncovered lists every upcoming shift still short of people; ?view=requests the shifts with an outstanding request; ?view=draft the upcoming weeks still to draft.`
    : everyone;
}

function viewsOf(access: PageAccess, href: string): string | undefined {
  if (href === SCHEDULE_HREF) return scheduleViews(access);
  if (href === '/admin/schedule/calendar') return '?month=YYYY-MM opens that month.';
  if (href === '/admin/sops') {
    return '/admin/sops/<slug> is one document and /admin/sops/<slug>#<section anchor> one section of it (the slugs and anchors read_sop and list_sops return).';
  }
  if (href === SHIFT_NOTES_HREF) {
    return '#note-<noteId> scrolls to one note (the url get_shift_notes gives each note). Filters, which combine: ?q=<words> only the notes with those words; ?status=open|todo|resolved (comma-separated for several); ?author=<names, comma-separated> only notes those people wrote.';
  }
  if (href === INVENTORY_HREF) {
    return '?item=<itemId> opens one item; ?filter=reorder shows what is low, ?filter=due what is due for a count.';
  }
  if (href === INVENTORY_ORDERS_HREF) return '?order=<orderId> scrolls to one order.';
  if (href === BOARDS_HREF) {
    return '/admin/boards/<board slug> is one board, and /admin/boards/<board slug>#card-<cardId> opens one task on it.';
  }
  if (href === ALL_GOALS_HREF) return '#goal-<goalId> opens one goal.';
  if (href === '/admin/incidents') {
    return '/admin/incidents/<incidentId> is one report. Filters on the list, which combine: ?status=open (anything not closed) or one status; ?severity=<severity>; ?category=<category>; ?range=30d|90d|1y|all; ?q=<words>.';
  }
  if (href === LOST_FOUND_HREF) {
    return '/admin/lost-found/<itemId> is one item. Tabs on the list: ?filter=on_hand (in the bin, the default), ?filter=due_for_donation, ?filter=claims, ?filter=closed (picked up or donated), ?filter=all; &q=<words> searches within the tab.';
  }
  if (href === NOTIFICATIONS_HREF) return '?unread=1 shows only what is unread.';
  if (href === '/admin/ask/artifacts') {
    return '/admin/ask/artifacts/<artifactId> opens one artifact as a full page (the url list_artifacts gives each).';
  }
  if (href === '/admin/ask/routines') {
    return '#routine-<routineId> scrolls to one of their routines and rings it (the url list_routines gives each).';
  }
  return undefined;
}

/** Every page this person may be shown. */
export function pagesForAgent(access: PageAccess): { pages: AgentPage[]; note: string } {
  const pages = searchablePages(toolsForAccess(access), access).map<AgentPage>((page) => {
    const views = viewsOf(access, page.href);
    return {
      url: page.href,
      title: page.title,
      under: page.hint,
      ...(page.description ? { about: page.description } : {}),
      ...(views ? { views } : {}),
    };
  });
  return {
    pages,
    note: `These are the pages this person holds. Pass one of these urls, or a dashboard url another tool returned, to open_page. Where a page lists views, a link can open it with that view or filter already applied: add them to its url as written there. Any of them can also point at words on the page: add ${MARK_PARAM}=<a few words exactly as the page shows them> to the address (or pass highlight to open_page) and the page scrolls to them and highlights them.`,
  };
}

export type PageResolution =
  | { ok: true; url: string; title: string }
  | { ok: false; status: number; error: string };

const MAX_URL_LENGTH = 600;
/** Only for parsing a path; never part of what is returned. */
const PARSE_BASE = 'https://dashboard.invalid';

/** A name for the page at `pathname`: the closest page in the directory. */
function titleOf(access: PageAccess, pathname: string): string {
  const match = searchablePages(toolsForAccess(access), access)
    .filter((page) => pathname === page.href || pathname.startsWith(`${page.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (!match) return 'the page';
  // A sub-page called "Calendar" reads better with its tool beside it.
  const top = match.href.split('/').length <= 3;
  return top || !match.hint ? match.title : `${match.title} (${match.hint})`;
}

/**
 * The address the chat should open for `raw`, or why not. Only a path under
 * /admin that this person may open; the query and the anchor ride along,
 * and `highlight` (words on the page to scroll to and mark) joins the query.
 */
export function resolvePage(access: PageAccess, raw: unknown, highlight?: unknown): PageResolution {
  const bad = (error: string, status = 400): PageResolution => ({ ok: false, status, error });
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return bad('url is required: a dashboard address such as /admin/schedule');
  // Control characters, spaces and backslashes have no place in an address.
  if (text.length > MAX_URL_LENGTH || /[\s\\]/.test(text) || /\p{Cc}/u.test(text)) {
    return bad('That is not a dashboard address');
  }
  if (!text.startsWith('/') || text.startsWith('//')) {
    return bad(
      'Only pages of the Pyre dashboard can be opened: give the address as a path, such as /admin/schedule'
    );
  }
  let url: URL;
  try {
    url = new URL(text, PARSE_BASE);
  } catch {
    return bad('That is not a dashboard address');
  }
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  if (url.origin !== PARSE_BASE || !(pathname === '/admin' || pathname.startsWith('/admin/'))) {
    return bad('Only pages of the Pyre dashboard (addresses under /admin) can be opened');
  }
  if (!canOpenPath(access, pathname)) {
    return bad(
      'This person does not hold that page, so it cannot be opened for them; an admin can grant it on /admin/users',
      403
    );
  }
  // Words to scroll to and highlight on the page ride in the address, so the
  // link the agent gives in its answer points at the same place. Markdown's
  // emphasis marks (quoted from a document's source) are not on the page.
  if (typeof highlight === 'string' && highlight.trim()) {
    const [mark] = marksOf(
      new URLSearchParams({ [MARK_PARAM]: highlight.replace(/[*`]|~~/g, '') }).toString()
    );
    if (mark && !url.searchParams.getAll(MARK_PARAM).includes(mark)) {
      url.searchParams.append(MARK_PARAM, mark);
    }
  }
  return { ok: true, url: `${pathname}${url.search}${url.hash}`, title: titleOf(access, pathname) };
}
