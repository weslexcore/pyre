// Pyre Agent taking the person to a page ("show me next week's schedule").
// The agent's open_page tool only asks: /api/agent/pyre checks that the
// person may open the address (lib/pyre-agent/pages) and the tool's result
// names it. The chat (SopAsk) reads that result off the answer's stream and
// asks for the navigation here; AdminLayout, which owns the router, makes it,
// so the chat's dock rides along to the new page with the answer still
// streaming into it.
//
// The chat and the layout's script are bundled apart, so they meet on a
// window event. Client-only, and free of the router's module so the chat's
// tests can load it.

/** The agent tool whose result is a page to open. */
export const OPEN_PAGE_TOOL = 'open_page';

const NAVIGATE_EVENT = 'pyre-agent:navigate';

export interface OpenedPage {
  url: string;
  title: string;
}

/**
 * Whether an address is one of the dashboard's own pages, as a path. The
 * server already checked the person may open it; this is only that the chat
 * never navigates anywhere else, whatever a result says.
 */
export function isDashboardAddress(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    url.length <= 600 &&
    (url === '/admin' || /^\/admin[/?#]/.test(url)) &&
    !/[\s\\]/.test(url)
  );
}

/** The page an open_page result asks for, or null when it asked for none (a refusal, a cut result). */
export function openedPageOf(output: string | undefined): OpenedPage | null {
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as { open?: { url?: unknown; title?: unknown } } | null;
    const url = parsed?.open?.url;
    if (!isDashboardAddress(url)) return null;
    const title = parsed?.open?.title;
    return { url, title: typeof title === 'string' && title ? title : 'the page' };
  } catch {
    return null;
  }
}

/** Ask the layout to open a page. False when the person is already on it. */
export function requestPage(url: string): boolean {
  if (!isDashboardAddress(url)) return false;
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (url === here) return false;
  window.dispatchEvent(new CustomEvent<string>(NAVIGATE_EVENT, { detail: url }));
  return true;
}

const GO_EVENT = 'pyre-agent:go';

/**
 * Go to a dashboard page through the layout's router, and nothing more: a
 * link followed out of an artifact, which is not the agent showing a page,
 * so the chat is not brought along.
 */
export function goToPage(url: string): void {
  if (!isDashboardAddress(url)) return;
  window.dispatchEvent(new CustomEvent<string>(GO_EVENT, { detail: url }));
}

/** The layout's side of goToPage. */
export function onGoToPage(listener: (url: string) => void): () => void {
  const handle = (event: Event) => {
    const url = (event as CustomEvent<unknown>).detail;
    if (isDashboardAddress(url)) listener(url);
  };
  window.addEventListener(GO_EVENT, handle);
  return () => window.removeEventListener(GO_EVENT, handle);
}

/** The layout's side: called with each address the chat asks for. */
export function onPageRequest(listener: (url: string) => void): () => void {
  const handle = (event: Event) => {
    const url = (event as CustomEvent<unknown>).detail;
    if (isDashboardAddress(url)) listener(url);
  };
  window.addEventListener(NAVIGATE_EVENT, handle);
  return () => window.removeEventListener(NAVIGATE_EVENT, handle);
}
