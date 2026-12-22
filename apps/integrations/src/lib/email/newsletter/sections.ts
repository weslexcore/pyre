// The sections /admin/newsletters files its issues under, and the order the
// page shows them in: the unnamed group first (where a new issue starts),
// then each section by position. Within a group an issue nobody has placed
// (sort_order 0) comes first, newest first, then the placed ones in hand
// order. The page, the routes and Pyre Agent all order by this. Client-safe.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { NewsletterDto, NewsletterSectionDto } from './api-types';

export const NEWSLETTER_SECTION_LIMITS = { name: 60, sections: 50, perSection: 200 } as const;

export const NEWSLETTER_SECTIONS_API = '/api/admin/newsletter-sections';
export const NEWSLETTER_ORDER_API = '/api/admin/newsletter-order';

const COLUMNS = 'id, name, sort_order';

/** Every section, in position order. */
export async function loadNewsletterSections(db: SupabaseClient): Promise<NewsletterSectionDto[]> {
  const { data, error } = await db
    .from('newsletter_sections')
    .select(COLUMNS)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw new Error(`Could not read the newsletter sections: ${error.message}`);
  return (data ?? []) as NewsletterSectionDto[];
}

type Placed = Pick<NewsletterDto, 'sectionId' | 'sortOrder' | 'createdAt'>;

/** Issues as the page shows them; `sections` is already in position order. */
export function issuesInOrder<I extends Placed>(
  issues: I[],
  sections: Pick<NewsletterSectionDto, 'id'>[]
): I[] {
  const rank = new Map(sections.map((section, index) => [section.id, index]));
  const rankOf = (issue: Placed) =>
    issue.sectionId === null ? -1 : (rank.get(issue.sectionId) ?? -1);
  return [...issues].sort(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      a.sortOrder - b.sortOrder ||
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}
