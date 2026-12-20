// Pyre Agent showing the person a page of the dashboard: "show me next
// week's schedule", "take me to the inventory", "open the closing
// checklist". list_pages is the directory of pages they hold (and the views
// some addresses take); open_page asks the integrations app whether they may
// open an address, and the chat they are in then takes them there. This side
// opens nothing: the tool's result is what the chat acts on.
//
// Both go through /api/agent/pyre as the person in the conversation
// (./boards callPyre), which resolves their page grants on every call
// (lib/pyre-agent/pages there). Only addresses under /admin are ever opened:
// a link on the dashboard's own site is cut down to its path here, and
// anything else is refused before the network.
//
// An address can point at one thing on a page (a shift, a note, a task: the
// urls the other tools return) and, with `highlight`, at words on it: the
// integrations app adds them to the address as ?mark=, and the page scrolls
// to them and highlights them (lib/client/markText there).

import type { KnowledgeScope } from '../role';
import { callPyre } from './boards';
import { siteUrl } from './urls';

const NOT_DASHBOARD =
  'Only pages of the Pyre dashboard can be opened: a url another tool returned, or one from list_pages. For any other site, give the person the link.';

const NOBODY_WATCHING =
  'Nobody is watching this conversation (a scheduled request, or a reply to a task comment), so there is no screen to open a page on. Link the page in the answer instead.';

/**
 * The dashboard path of an address: a path as it is, a link on the
 * dashboard's own site (what every tool's `url` is) without its origin, and
 * null for anything else.
 */
export function dashboardPath(raw: string): string | null {
  const url = raw.trim();
  if (url.startsWith('/')) return url.startsWith('//') ? null : url;
  const base = siteUrl('');
  if (url === base) return '/admin';
  return url.startsWith(`${base}/`) ? url.slice(base.length) : null;
}

export function listPages(scope: KnowledgeScope, signal?: AbortSignal) {
  return callPyre(scope, null, 'pages', {}, signal);
}

/**
 * Ask for a page to be opened on the person's screen. `watched` is whether
 * anyone is in the chat: a routine's run and a task-comment reply have no
 * screen, and are told so.
 */
export async function openPage(
  scope: KnowledgeScope,
  input: { url: string; highlight?: string },
  watched: boolean,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  if (!watched) return { error: NOBODY_WATCHING };
  const path = dashboardPath(input.url);
  if (!path) return { error: NOT_DASHBOARD };
  const highlight = input.highlight?.trim();
  const result = await callPyre(
    scope,
    null,
    'open_page',
    highlight ? { url: path, highlight } : { url: path },
    signal
  );
  if ('error' in result) return result;
  return {
    ...result,
    note: 'Opening on their screen now, with the chat beside it. Say which page is open and link it with the url above, which points at the same place. You cannot see the page: what you say about what is on it comes from the other tools.',
  };
}
