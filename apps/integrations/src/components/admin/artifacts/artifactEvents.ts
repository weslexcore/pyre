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

export function openArtifactBeside(id: string): void {
  window.dispatchEvent(new CustomEvent<string>(OPEN_ARTIFACT_EVENT, { detail: id }));
}

export function announceArtifactsChanged(): void {
  window.dispatchEvent(new Event(ARTIFACTS_CHANGED_EVENT));
}
