// Opening an artifact beside whatever page the person is on (ArtifactPeek,
// mounted once in AdminLayout). The chat's card and the library ask with
// this event; a plain click on a link to an artifact anywhere in admin asks
// the same way. Client-only.

import { ARTIFACTS_HREF } from '@/lib/pyre-agent/artifact-types';

export const OPEN_ARTIFACT_EVENT = 'pyre-artifact:open';
/** Told when an artifact was kept, renamed, shared or deleted, so lists read again. */
export const ARTIFACTS_CHANGED_EVENT = 'pyre-artifact:changed';

/** On a link: go to the artifact's full page instead of opening it beside this one. */
export const FULL_PAGE_ATTR = 'data-artifact-full';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PATH_RE = new RegExp(`^${ARTIFACTS_HREF}/(${UUID})/?$`, 'i');

/** The artifact a link points at, when it is one of this site's artifact pages. */
export function artifactIdOfHref(href: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const match = PATH_RE.exec(url.pathname);
  return match ? match[1].toLowerCase() : null;
}

/**
 * The full Pyre Agent page, when it is wide enough, shows an artifact as a
 * column beside its chat (ArtifactBeside) instead of the panel over the page,
 * so the person can keep talking while they look at it. It claims that here;
 * ArtifactPeek asks before it opens its own panel.
 */
const SPLIT_MEDIA = '(min-width: 1024px)';
let split: ((id: string) => void) | null = null;

export function claimArtifactSplit(open: (id: string) => void): () => void {
  split = open;
  return () => {
    if (split === open) split = null;
  };
}

/** Open it beside the chat when the page has claimed that and there is room; false otherwise. */
export function openInSplit(id: string): boolean {
  if (!split || !window.matchMedia(SPLIT_MEDIA).matches) return false;
  split(id);
  return true;
}

export function openArtifactBeside(id: string): void {
  window.dispatchEvent(new CustomEvent<string>(OPEN_ARTIFACT_EVENT, { detail: id }));
}

export function announceArtifactsChanged(): void {
  window.dispatchEvent(new Event(ARTIFACTS_CHANGED_EVENT));
}
