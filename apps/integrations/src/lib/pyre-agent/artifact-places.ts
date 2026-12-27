// Where a person filed the artifacts in their library
// (pyre_agent_artifact_places): theirs and the ones shared with them, each
// person's own arrangement. The sections are an owned shelf (lib/email/sections
// ARTIFACT_SHELF). Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { ARTIFACT_SHELF, type EmailSection, loadSections } from '@/lib/email/sections';
import type { ArtifactPlace } from './artifact-types';
import { ARTIFACTS, artifactRole, type PyreAgentArtifactRow } from './artifacts';

/** The person's sections, and where each artifact they placed sits, by its id. */
export async function loadArtifactShelf(
  db: SupabaseClient,
  email: string
): Promise<{ sections: EmailSection[]; places: Record<string, ArtifactPlace> }> {
  try {
    const [sections, { data, error }] = await Promise.all([
      loadSections(db, ARTIFACT_SHELF, email),
      db
        .from(ARTIFACT_SHELF.itemTable)
        .select('id, section_id, sort_order')
        .eq('owner_email', email),
    ]);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { id: string; section_id: string | null; sort_order: number }[];
    return {
      sections,
      places: Object.fromEntries(
        rows.map((row) => [row.id, { sectionId: row.section_id, sortOrder: row.sort_order }])
      ),
    };
  } catch (error) {
    // The library still lists, in one group.
    console.error('[artifact-places] read failed:', error);
    return { sections: [], places: {} };
  }
}

/** Gives each artifact they may open a place of its own to move, where it has none yet. */
export async function ensureArtifactPlaces(
  db: SupabaseClient,
  email: string,
  ids: string[]
): Promise<void> {
  const { data, error } = await db
    .from(ARTIFACTS)
    .select('id, owner_email, shared_with_staff, session_id')
    .in('id', ids);
  if (error) throw new Error(`Could not read the artifacts: ${error.message}`);
  const rows = (data ?? []) as Pick<
    PyreAgentArtifactRow,
    'id' | 'owner_email' | 'shared_with_staff' | 'session_id'
  >[];
  const roles = await Promise.all(rows.map((row) => artifactRole(db, email, row)));
  const open = rows.filter((_, index) => roles[index] !== null);
  if (open.length === 0) return;
  const { error: placeError } = await db.from(ARTIFACT_SHELF.itemTable).upsert(
    open.map(({ id }) => ({ owner_email: email, id })),
    { onConflict: 'owner_email,id', ignoreDuplicates: true }
  );
  if (placeError) throw new Error(`Could not place the artifacts: ${placeError.message}`);
}
