// The journeys in the order /admin/journeys shows them (lib/email/sections).
// Client-safe.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  type EmailSection,
  inSectionOrder,
  JOURNEY_SHELF,
  loadSections,
} from '@/lib/email/sections';

export const loadJourneySections = (db: SupabaseClient): Promise<EmailSection[]> =>
  loadSections(db, JOURNEY_SHELF);

/** Journeys as the page shows them; `sections` is already in position order. */
export function journeysInOrder<
  J extends { sectionId: string | null; sortOrder: number; name: string },
>(journeys: J[], sections: Pick<EmailSection, 'id'>[]): J[] {
  return inSectionOrder(journeys, sections, (a, b) => a.name.localeCompare(b.name));
}
