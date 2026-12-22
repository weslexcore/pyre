// Storage for the artifacts a person pins to the dashboard home page
// (pyre_agent_artifact_pins). Reads skip anything they can no longer open,
// so an unshared or archived artifact drops off the strip without a write.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getPeopleNames } from '@/lib/sops/people';
import { MAX_ARTIFACT_PINS, type PinnedArtifact } from './artifact-pin-list';
import { ARTIFACTS, artifactRole, type PyreAgentArtifactRow } from './artifacts';

export const ARTIFACT_PINS = 'pyre_agent_artifact_pins';

type PinRow = Pick<
  PyreAgentArtifactRow,
  | 'id'
  | 'owner_email'
  | 'title'
  | 'kind'
  | 'saved_at'
  | 'archived_at'
  | 'shared_with_staff'
  | 'session_id'
  | 'updated_at'
>;

/** The person's pinned ids in order; [] when storage fails (pins never block a page). */
export async function loadPinIds(db: SupabaseClient, email: string): Promise<string[]> {
  const { data, error } = await db
    .from(ARTIFACT_PINS)
    .select('artifact_id')
    .eq('email', email)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
    .limit(MAX_ARTIFACT_PINS);
  if (error) {
    console.error('[artifact-pins] read failed:', error.message);
    return [];
  }
  return ((data ?? []) as { artifact_id: string }[]).map((row) => row.artifact_id);
}

/** Whether this person may pin this artifact: one they can open that is kept and not archived. */
async function pinnable(db: SupabaseClient, email: string, row: PinRow): Promise<boolean> {
  if (row.archived_at !== null || row.saved_at === null) return false;
  return (await artifactRole(db, email, row)) !== null;
}

async function loadRows(db: SupabaseClient, ids: string[]): Promise<PinRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await db
    .from(ARTIFACTS)
    .select(
      'id, owner_email, title, kind, saved_at, archived_at, shared_with_staff, session_id, updated_at'
    )
    .in('id', ids);
  if (error) throw new Error(error.message);
  return (data ?? []) as PinRow[];
}

/** The home page's strip: the pinned artifacts the person can still open, in their order. */
export async function loadPinnedArtifacts(
  db: SupabaseClient,
  email: string
): Promise<PinnedArtifact[]> {
  try {
    const ids = await loadPinIds(db, email);
    const rows = await loadRows(db, ids);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
    const open = await Promise.all(ordered.map((row) => pinnable(db, email, row)));
    const kept = ordered.filter((_, index) => open[index]);
    const names = await getPeopleNames(
      kept.filter((row) => row.owner_email !== email).map((row) => row.owner_email)
    );
    return kept.map((row) => ({
      id: row.id,
      title: row.title,
      kind: row.kind,
      ownerName: row.owner_email === email ? null : names[row.owner_email] || 'A colleague',
      updatedAt: row.updated_at,
    }));
  } catch (error) {
    console.error('[artifact-pins] strip failed:', error);
    return [];
  }
}

/**
 * Replace the person's pins with `ids`, in that order. Every id must be an
 * artifact they may open and that is kept; pins they had that are no longer
 * open to them may stay out of `ids` without complaint.
 */
export async function savePinIds(
  db: SupabaseClient,
  email: string,
  ids: string[]
): Promise<{ ok: true; ids: string[] } | { ok: false; error: string; status: number }> {
  let rows: PinRow[];
  try {
    rows = await loadRows(db, ids);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Read failed',
      status: 500,
    };
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const id of ids) {
    const row = byId.get(id);
    if (!row || !(await pinnable(db, email, row))) {
      return {
        ok: false,
        error: row && row.saved_at === null ? 'Keep it first, then pin it' : 'Artifact not found',
        status: row ? 400 : 404,
      };
    }
  }

  const { error: clearError } = await db.from(ARTIFACT_PINS).delete().eq('email', email);
  if (clearError) return { ok: false, error: clearError.message, status: 500 };
  if (ids.length > 0) {
    const { error } = await db
      .from(ARTIFACT_PINS)
      .insert(ids.map((artifact_id, sort_order) => ({ email, artifact_id, sort_order })));
    if (error) return { ok: false, error: error.message, status: 500 };
  }
  return { ok: true, ids };
}
