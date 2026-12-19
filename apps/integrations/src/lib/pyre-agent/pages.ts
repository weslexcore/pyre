// Pyre Agent showing someone a page of the dashboard: "show me next week's
// schedule", "take me to the inventory", "open the closing checklist". The
// agent names an address under /admin (one a tool returned, or one from the
// directory here); this decides whether the person in the conversation may
// open it, and the chat they are in then takes them there (SopAsk, through
// lib/pyre-agent/open-page). Nothing is opened for anyone else, and nothing
// outside the dashboard is ever opened.
//
// The directory is the one the global search lists (adminTools
// searchablePages): the pages this person holds, and their sub-pages. A few
// pages take a view in the address; those say how.
//
// Pure: the caller resolves the person's access (/api/agent/pyre).

import {
  canOpenPath,
  hasScheduleManage,
  type PageAccess,
  searchablePages,
  toolsForAccess,
} from '@/components/admin/adminTools';

/** One page the agent may open for this person. */
export interface AgentPage {
  url: string;
  title: string;
  /** Where it lives: its section, or the tool it is a sub-page of. */
  under: string;
  about?: string;
  /** The views its address takes, when it takes any. */
  views?: string;
}

const SCHEDULE_HREF = '/admin/schedule';

/** The schedule board's deep links (ScheduleBoard readLink). */
function scheduleViews(access: PageAccess): string {
  const everyone =
    '?view=week&date=YYYY-MM-DD opens the week holding that date; ?view=month&month=YYYY-MM a month; ?view=set the schedule that is set in stone (where it opens by default).';
  return hasScheduleManage(access)
    ? `${everyone} For this person, who manages the schedule: ?view=uncovered lists every upcoming shift still short of people; ?view=requests the shifts with an outstanding request; ?view=draft the upcoming weeks still to draft.`
    : everyone;
}

function viewsOf(access: PageAccess, href: string): string | undefined {
  if (href === SCHEDULE_HREF) return scheduleViews(access);
  if (href === '/admin/schedule/calendar') return '?month=YYYY-MM opens that month.';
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
    note: 'These are the pages this person holds. Pass one of these urls, or a dashboard url another tool returned, to open_page.',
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
 * /admin that this person may open; the query and the anchor ride along.
 */
export function resolvePage(access: PageAccess, raw: unknown): PageResolution {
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
  return { ok: true, url: `${pathname}${url.search}${url.hash}`, title: titleOf(access, pathname) };
}
