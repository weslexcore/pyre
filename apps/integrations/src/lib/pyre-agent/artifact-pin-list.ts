// The pinned-artifacts list as the browser and the server both handle it: a
// plain array of artifact ids, first = leftmost on the home page. Pure;
// client-bundle-safe. Storage is lib/pyre-agent/artifact-pins.

/** The most artifacts one person pins. */
export const MAX_ARTIFACT_PINS = 24;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The ids as a pin list: each once, in order; null when it is not a list of ids or too long. */
export function cleanPinIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ARTIFACT_PINS) return null;
  if (!value.every((id) => typeof id === 'string' && UUID.test(id))) return null;
  return [...new Set((value as string[]).map((id) => id.toLowerCase()))];
}

/** Pin `id` at the end, or take it off. */
export function togglePinId(ids: string[], id: string, on: boolean): string[] {
  const without = ids.filter((other) => other !== id);
  return on ? [...without, id] : without;
}

/** One pinned artifact as the home page draws it. */
export interface PinnedArtifact {
  id: string;
  title: string;
  kind: string;
  /** Whose it is, when it is someone else's. */
  ownerName: string | null;
  updatedAt: string;
}
