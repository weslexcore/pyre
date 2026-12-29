// The newsletters in the order /admin/newsletters shows them (lib/email/sections).
// Within a group an issue nobody has placed (sort_order 0) comes first, newest
// first, then the placed ones in hand order. Client-safe.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  type EmailSection,
  inSectionOrder,
  loadSections,
  NEWSLETTER_SHELF,
} from '@/lib/email/sections';
import type { NewsletterDto } from './api-types';

export const loadNewsletterSections = (db: SupabaseClient): Promise<EmailSection[]> =>
  loadSections(db, NEWSLETTER_SHELF);

/** Issues as the page shows them; `sections` is already in position order. */
export function issuesInOrder<
  I extends Pick<NewsletterDto, 'sectionId' | 'sortOrder' | 'createdAt'>,
>(issues: I[], sections: Pick<EmailSection, 'id'>[]): I[] {
  return inSectionOrder(
    issues,
    sections,
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}
