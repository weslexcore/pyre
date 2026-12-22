// The person's pinned artifacts, shared by every Pin button on the page: one
// read of /api/admin/artifact-pins, and each change writes the whole list
// and tells the other buttons (and the home page's strip) through an event.

import { useEffect, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { togglePinId } from '@/lib/pyre-agent/artifact-pin-list';

export const ARTIFACT_PINS_API = '/api/admin/artifact-pins';
/** Fired on document with the new id list as detail. */
export const ARTIFACT_PINS_EVENT = 'pyre:artifact-pins';

let current: string[] | null = null;
let loading: Promise<string[]> | null = null;

function announce(ids: string[]) {
  current = ids;
  document.dispatchEvent(new CustomEvent<string[]>(ARTIFACT_PINS_EVENT, { detail: ids }));
}

function load(): Promise<string[]> {
  if (current) return Promise.resolve(current);
  loading ??= sendJson<{ ids: string[] }>(ARTIFACT_PINS_API, 'GET')
    .then((result) => {
      current = result.ids;
      return result.ids;
    })
    .catch(() => {
      loading = null;
      return [];
    });
  return loading;
}

/** Save `ids` as the whole pin list; on failure the old list comes back and the error is thrown. */
export async function saveArtifactPins(ids: string[]): Promise<string[]> {
  const before = current ?? [];
  announce(ids);
  try {
    const result = await sendJson<{ ids: string[] }>(ARTIFACT_PINS_API, 'PUT', { ids });
    announce(result.ids);
    return result.ids;
  } catch (error) {
    announce(before);
    throw error;
  }
}

/** Pin or unpin one artifact. */
export async function setArtifactPinned(id: string, on: boolean): Promise<string[]> {
  return saveArtifactPins(togglePinId(await load(), id, on));
}

/** The pinned ids (null until read), kept current. */
export function useArtifactPins(initial?: string[]): string[] | null {
  const [ids, setIds] = useState<string[] | null>(initial ?? current);
  useEffect(() => {
    if (initial && !current) current = initial;
    const listen = (event: Event) => setIds((event as CustomEvent<string[]>).detail);
    document.addEventListener(ARTIFACT_PINS_EVENT, listen);
    if (!initial) void load().then(setIds);
    return () => document.removeEventListener(ARTIFACT_PINS_EVENT, listen);
  }, [initial]);
  return ids;
}
