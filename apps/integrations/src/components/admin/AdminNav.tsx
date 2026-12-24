import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizePins, TOOL_PINS_EVENT } from '@/lib/admin/pinOrder';
import { useStaffEntry } from '@/lib/client/staffDirectory';
import { useDismiss } from '@/lib/client/useDismiss';
import { HEADER_PANEL_EXIT_MS, usePresence } from '@/lib/client/usePresence';
import {
  ACCOUNT_HREF,
  ADMIN_TOOL_SECTIONS,
  type AdminTool,
  menuPath,
  STAFF_PAGES,
} from './adminTools';
import { ChevronRightIcon } from './ChatIcons';
import { StaffAvatar } from './StaffAvatar';
import { ToolIcon } from './ToolIcon';

interface AdminNavProps {
  currentPath: string;
  userEmail: string;
  /** Pre-filtered by AdminLayout to the tools this user may view. */
  tools: AdminTool[];
  /** The user's ordered pinned tool hrefs (the menu's Pinned group). */
  pinnedHrefs: string[];
  /** Counts to show beside a tool, by href (e.g. suggestions waiting for a decision). */
  badges?: Record<string, number>;
}

interface NavItem {
  href: string;
  label: string;
}

interface NavGroup {
  /** Section heading, or null for the ungrouped links at the top. */
  label: string | null;
  items: NavItem[];
}

function isActive(currentPath: string, href: string): boolean {
  // The dashboard is the parent of every tool page, so it only counts as
  // active on an exact match.
  if (href === '/admin') return currentPath === '/admin' || currentPath === '/admin/';
  const path = menuPath(currentPath);
  return path === href || path.startsWith(`${href}/`);
}

const LINK_BASE =
  'rounded-md border px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wide transition-colors';
const LINK_IDLE =
  'border-white/20 text-[var(--pyre-creme)] hover:border-white/40 hover:bg-white/10';

/**
 * Shared admin nav: a single menu button at every breakpoint that opens a
 * dropdown of the tools this user may view — full-width on mobile, anchored
 * to the right on md+. The panel anchors to the sticky header, which
 * AdminLayout marks `position: relative`.
 *
 * The tools are grouped under the same section headings, in the same order,
 * as the cards on the /admin dashboard, so the menu reads as that same
 * directory in a narrower shape.
 */
export function AdminNav({
  currentPath,
  userEmail,
  tools,
  pinnedHrefs,
  badges = {},
}: AdminNavProps) {
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open, HEADER_PANEL_EXIT_MS);
  // Server-rendered pins, kept live by the dashboard island's CustomEvent so
  // pinning a card updates the open page's menu without a navigation.
  const [pins, setPins] = useState(pinnedHrefs);
  const navRef = useRef<HTMLElement>(null);
  const userName = useStaffEntry(userEmail)?.name || userEmail.split('@')[0] || 'Account';

  useEffect(() => {
    const handlePins = (event: Event) => {
      const detail = (event as CustomEvent<string[]>).detail;
      if (Array.isArray(detail)) setPins(detail);
    };
    document.addEventListener(TOOL_PINS_EVENT, handlePins);
    return () => document.removeEventListener(TOOL_PINS_EVENT, handlePins);
  }, []);

  const toolByHref = new Map(tools.map((tool) => [tool.href, tool]));
  const pinnedItems = normalizePins(
    pins,
    tools.map((tool) => tool.href)
  ).map((href) => {
    const tool = toolByHref.get(href) as AdminTool;
    return { href: tool.href, label: tool.title };
  });

  const groups: NavGroup[] = [
    // Home, then the two pages everyone holds (messages from the admins and
    // the inbox behind the bell), ahead of the per-user tool sections.
    {
      label: null,
      items: [
        { href: '/admin', label: 'Home' },
        ...STAFF_PAGES.map((page) => ({ href: page.href, label: page.title })),
      ],
    },
    // Pinned tools first, in the user's order; they stay in their sections
    // below too, mirroring the dashboard.
    ...(pinnedItems.length > 0 ? [{ label: 'Pinned', items: pinnedItems }] : []),
    ...ADMIN_TOOL_SECTIONS.map((section) => ({
      label: section.label,
      items: tools
        .filter((tool) => tool.section === section.key)
        .map((tool) => ({ href: tool.href, label: tool.title })),
    })).filter((group) => group.items.length > 0),
  ];
  const waiting = Object.values(badges).some((count) => count > 0);
  // Label the button with where you are, since there is no active chip now.
  const currentLabel =
    groups.flatMap((group) => group.items).find((item) => isActive(currentPath, item.href))
      ?.label ?? 'Menu';

  const closeMenu = useCallback(() => setOpen(false), []);
  useDismiss(navRef, open, closeMenu);

  return (
    <nav ref={navRef} aria-label="Admin tools">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="admin-menu"
        aria-label={open ? 'Close admin menu' : 'Open admin menu'}
        onClick={() => setOpen((v) => !v)}
        className="relative flex h-10 w-10 items-center justify-center gap-2 rounded-md border border-white/20 text-[var(--pyre-creme)] transition-colors hover:border-white/40 hover:bg-white/10 md:w-auto md:px-3"
      >
        {/* Something in the menu is waiting on this person (a badge below). */}
        {waiting && !open && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-[var(--pyre-gold)]"
          />
        )}
        {open ? (
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path
              d="M3 3l12 12M15 3L3 15"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 18 14" fill="none" aria-hidden="true">
            <path
              d="M1 1h16M1 7h16M1 13h16"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        )}
        <span className="hidden font-mono text-xs font-bold uppercase tracking-wide md:inline">
          {currentLabel}
        </span>
      </button>

      {mounted && (
        <div
          id="admin-menu"
          inert={closing}
          data-closing={closing || undefined}
          // The panel hangs off a sticky header, so anything past the bottom
          // of the viewport can never be scrolled to — the header (and the
          // panel with it) stays put as the page scrolls. Cap the panel at
          // the space below the header and scroll the list inside it instead,
          // keeping the account row pinned to the bottom. overscroll-contain
          // stops that scroll from chaining to the page behind the menu.
          className="header-panel absolute inset-x-0 top-full flex max-h-[calc(100dvh-4.25rem)] flex-col border-t border-white/10 bg-[var(--pyre-black)] shadow-lg md:inset-x-auto md:right-4 md:mt-2 md:max-h-[calc(100dvh-5rem)] md:w-80 md:rounded-md md:border md:border-white/10"
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-2 md:px-2">
            {groups.map((group) => (
              <div key={group.label ?? 'home'} className="mt-3 first:mt-0">
                {group.label && (
                  <div className="pb-1 font-mono text-[10px] font-bold uppercase tracking-wide text-white/40 md:px-2">
                    {group.label}
                  </div>
                )}
                <ul>
                  {group.items.map((item) => (
                    <li
                      key={item.href}
                      className="border-b border-white/5 last:border-b-0 md:border-b-0"
                    >
                      <a
                        href={item.href}
                        // "tap" (not the default "hover"): Astro binds hover
                        // listeners by walking the DOM on astro:page-load, which
                        // misses these — the dropdown only renders once opened.
                        // The tap strategy is delegated on document, so it catches
                        // client-rendered links and still fires on mousedown,
                        // before the click completes.
                        data-astro-prefetch="tap"
                        aria-current={isActive(currentPath, item.href) ? 'page' : undefined}
                        className={`flex items-center gap-3 rounded py-3 font-mono text-sm font-bold uppercase tracking-wide transition-colors md:px-2 md:py-2 md:text-xs md:hover:bg-white/10 ${
                          isActive(currentPath, item.href)
                            ? 'text-[var(--pyre-red)]'
                            : 'text-[var(--pyre-creme)] hover:text-white'
                        }`}
                      >
                        <ToolIcon
                          href={item.href}
                          className={`h-5 w-5 shrink-0 md:h-4 md:w-4 ${
                            isActive(currentPath, item.href) ? '' : 'text-[var(--pyre-gold)]'
                          }`}
                        />
                        <span className="min-w-0">{item.label}</span>
                        {(badges[item.href] ?? 0) > 0 && (
                          <span className="rounded-full bg-[var(--pyre-gold)]/20 px-1.5 py-0.5 text-[10px] text-[var(--pyre-gold)]">
                            {badges[item.href]}
                          </span>
                        )}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 px-4 py-3 md:px-3">
            <a
              href={ACCOUNT_HREF}
              title="Your account: name, email, photo and sign-in methods"
              data-astro-prefetch="tap"
              aria-current={isActive(currentPath, ACCOUNT_HREF) ? 'page' : undefined}
              className="group -my-1 -ml-2 flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 font-mono transition-colors hover:bg-white/10"
            >
              <StaffAvatar email={userEmail} size="md" />
              <span className="min-w-0 flex-1">
                <span
                  className={`block truncate text-xs font-bold ${
                    isActive(currentPath, ACCOUNT_HREF)
                      ? 'text-[var(--pyre-red)]'
                      : 'text-[var(--pyre-creme)]'
                  }`}
                >
                  {userName}
                </span>
                <span className="block truncate text-[10px] text-white/50">{userEmail}</span>
              </span>
              <ChevronRightIcon className="h-4 w-4 shrink-0 text-white/50 transition-colors group-hover:text-white" />
            </a>
            {/* A POST, so nothing can sign someone out by fetching a URL.
                data-astro-reload forces a full navigation rather than a
                client-side swap, which tears down the JS realm — otherwise
                the lib/client/cachedJson entries would outlive the session
                in memory, on studio machines people share. */}
            <form method="post" action="/api/auth/logout" data-astro-reload className="shrink-0">
              <button type="submit" className={`${LINK_BASE} ${LINK_IDLE}`}>
                Log Out
              </button>
            </form>
          </div>
        </div>
      )}
    </nav>
  );
}
