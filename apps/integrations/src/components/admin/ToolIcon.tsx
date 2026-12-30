// The line icon for each admin tool, shown beside its title on the dashboard
// in the nav menu (which also lists Home and the pages every staff member has),
// and beside the global search's results.
// Kept apart from adminTools.ts, which server code imports for access checks.
// A new tool needs an entry here: ToolIcon.test.ts fails without one.
import {
  ASK_HREF,
  BOARDS_HREF,
  EMAILS_HREF,
  MESSAGES_HREF,
  NOTIFICATIONS_HREF,
  SETTINGS_TOOL,
  SHIFT_NOTES_HREF,
  SUGGESTIONS_HREF,
  USERS_HREF,
} from './adminTools';
import { FlameIcon } from './ChatIcons';

/** Path data on a 24x24 grid, by tool href. Pyre Agent uses its launcher's flame instead. */
const TOOL_ICON_PATHS: Record<string, string> = {
  // A house.
  '/admin': 'M4 10.5L12 4l8 6.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-8.5ZM9.5 20v-6h5v6',
  // A speech bubble.
  [MESSAGES_HREF]:
    'M5 4.5h14a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1h-7l-4.5 4v-4H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1ZM8 8.5h8M8 12h5',
  // A bell.
  [NOTIFICATIONS_HREF]:
    'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5ZM10 20.5a2.1 2.1 0 0 0 4 0',
  // A person with a check: guests checking in.
  '/admin/guests':
    'M15 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20M8.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM16 11l2 2 4-4',
  // A water drop.
  '/admin/water':
    'M12 3s6.5 6.2 6.5 11a6.5 6.5 0 0 1-13 0C5.5 9.2 12 3 12 3ZM12 17.5A3.5 3.5 0 0 1 8.5 14',
  // A notebook page and pen.
  [SHIFT_NOTES_HREF]:
    'M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M18 3.5a2.1 2.1 0 0 1 3 3L12.5 15 9 16l1-3.5L18 3.5Z',
  // A clipboard checklist.
  '/admin/sops':
    'M9 4H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2M9 3h6v3.5H9V3ZM8.5 13.5l2.5 2.5 4.5-5',
  // A box.
  '/admin/inventory': 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3ZM4 7.5l8 4.5 8-4.5M12 12v9M8 5.25l8 4.5',
  // A warning triangle.
  '/admin/incidents': 'M12 4l9 16H3L12 4ZM12 10v4.5M12 17.25v.01',
  // A magnifying glass.
  '/admin/lost-found': 'M10.5 17.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM15.5 15.5L21 21',
  // A calendar.
  '/admin/schedule':
    'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM4 10h16M8 3v4M16 3v4M8 14h2M14 14h2',
  // Board columns.
  [BOARDS_HREF]:
    'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM8 8v8M12 8v4M16 8v6',
  // A calendar with a check.
  '/admin/schedule-lint':
    'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM4 10h16M8 3v4M16 3v4M9 15l2 2 4-4',
  // An envelope with a letter coming out of it.
  [EMAILS_HREF]:
    'M3.5 10.5V19a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1v-8.5M3.5 10.5L12 16l8.5-5.5M3.5 10.5L6 8.7M20.5 10.5L18 8.7M6 12V4h12v8M9 7.5h6M9 10.5h6',
  // Two people and a list.
  '/admin/subscribers':
    'M14 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM16 6h6M16 10h6M18 14h4',
  // Two overlapping circles.
  '/admin/segments': 'M15 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM21 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z',
  // A path between two stops.
  '/admin/journeys':
    'M6 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8.5 18.5H16a3.25 3.25 0 0 0 0-6.5H8a3.25 3.25 0 0 1 0-6.5h7.5',
  // A newspaper.
  '/admin/newsletters':
    'M4 5h13v13a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2V5ZM17 9h4v9a2 2 0 0 1-4 0M7.5 9h6M7.5 12.5h6M7.5 16h6',
  // An envelope.
  '/admin/email-templates':
    'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM3.5 7l8.5 6 8.5-6',
  // A megaphone.
  '/admin/campaigns': 'M3 10v4h4l11 5V5L7 10H3ZM7 14l1.5 6H11l-1-4.6M21 10.5v3',
  // A framed picture with a sun over hills.
  '/admin/social':
    'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM3 16l5-5 4 4 3-3 6 6M15.5 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  // A price tag.
  '/admin/partners':
    'M3.5 4.5v7L12 20a1.5 1.5 0 0 0 2 0l6-6a1.5 1.5 0 0 0 0-2l-8.5-8.5h-7a1 1 0 0 0-1 1ZM8 8v.01',
  // A gift.
  '/admin/referrals':
    'M4 8h16v4H4V8ZM5.5 12v8h13v-8M12 8v12M12 8S11 3.5 8.5 3.5a2.25 2.25 0 0 0 0 4.5H12ZM12 8s1-4.5 3.5-4.5a2.25 2.25 0 0 1 0 4.5H12Z',
  // A bar chart.
  '/admin/email': 'M4 4v16h16M8.5 16v-4M13 16V8M17.5 16v-6',
  // A pulse line.
  '/admin/webhooks': 'M3 12h4l3-8 4 16 3-8h4',
  // A light bulb.
  [SUGGESTIONS_HREF]: 'M9 17c0-2-3-3.5-3-7.5a6 6 0 0 1 12 0c0 4-3 5.5-3 7.5H9ZM9.5 20.5h5',
  // Two people.
  [USERS_HREF]:
    'M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM21 20v-1.5a4 4 0 0 0-3-3.85M15.5 4.15a3.5 3.5 0 0 1 0 6.7',
  // Sliders.
  [SETTINGS_TOOL.href]:
    'M4 7h9M17 7h3M4 17h3M11 17h9M15 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM9 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
};

export function hasToolIcon(href: string): boolean {
  return href === ASK_HREF || href in TOOL_ICON_PATHS;
}

/**
 * The tool a link belongs to, so anything under a tool (a sub-page, a board, a
 * task's #card link, a note's ?q= link) wears that tool's icon. Never falls
 * back to Home, which is the parent of everything.
 */
export function toolIconHref(href: string): string | null {
  let path = href.split(/[?#]/)[0];
  if (path === '/admin') return path;
  while (path.startsWith('/admin/')) {
    if (hasToolIcon(path)) return path;
    path = path.slice(0, path.lastIndexOf('/'));
  }
  return null;
}

/** Decorative: a title always sits next to it. */
export function ToolIcon({ href, className = 'h-5 w-5' }: { href: string; className?: string }) {
  const tool = toolIconHref(href);
  if (!tool) return null;
  if (tool === ASK_HREF) return <FlameIcon className={className} />;
  const path = TOOL_ICON_PATHS[tool];
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={path} />
    </svg>
  );
}
