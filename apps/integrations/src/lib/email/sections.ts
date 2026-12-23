// The sections the Newsletters, Journeys and Templates pages file their things under, and
// the order the pages show them in: the unnamed group first (where a new one
// starts), then each section by position. What differs between the pages
// is an EmailShelf; the routes (./section-routes), the drag and drop
// (components/admin/SectionShelf) and Pyre Agent (lib/pyre-agent/email-sections)
// all work from it. A person's own Pyre Agent routines and artifacts
// (/admin/ask/routines, /admin/ask/artifacts) are filed the same way, on
// shelves only they see (`owned`). Client-safe.

import type { SupabaseClient } from '@supabase/supabase-js';

export const SECTION_LIMITS = { name: 60, sections: 50, perSection: 200 } as const;

export const SECTION_COLUMNS = 'id, name, sort_order';

export interface EmailSection {
  id: string;
  name: string;
  sort_order: number;
}

export interface EmailShelf {
  page: string;
  title: string;
  /** One of the things filed, and several; the plural is also what Pyre Agent's tool calls them. */
  noun: string;
  plural: string;
  sectionTable: string;
  itemTable: string;
  /** What orders things at the same position. */
  tie: { column: string; ascending: boolean };
  /** POST { name }, PATCH { id, name }, DELETE ?id= */
  sections: string;
  /** PUT { sectionIds } or { sectionId, [itemIds]: ids } */
  order: string;
  itemIds: string;
  /** Said when a section can't be deleted because it isn't empty. */
  notEmptyNote?: string;
  /**
   * Each person has their own: both tables carry owner_email, and nothing is
   * read or written but the caller's rows.
   */
  owned?: boolean;
  /**
   * The items are only places, so deleting a section just unfiles what is in
   * it. For a page that hides some of them (an archived artifact), where
   * "move them out first" could not be done.
   */
  unfilesOnDelete?: boolean;
}

/** On an owned shelf, a query on either table kept to one person's rows. */
export function ownRows<Q>(query: Q, shelf: EmailShelf, owner: string | undefined): Q {
  if (!shelf.owned) return query;
  if (!owner) throw new Error(`The ${shelf.noun} sections need to know whose they are`);
  return (query as { eq(column: string, value: string): Q }).eq('owner_email', owner);
}

export const NEWSLETTER_SHELF: EmailShelf = {
  page: '/admin/newsletters',
  title: 'Newsletters',
  noun: 'newsletter',
  plural: 'newsletters',
  sectionTable: 'newsletter_sections',
  itemTable: 'newsletters',
  tie: { column: 'created_at', ascending: false },
  sections: '/api/admin/newsletter-sections',
  order: '/api/admin/newsletter-order',
  itemIds: 'newsletterIds',
};

export const JOURNEY_SHELF: EmailShelf = {
  page: '/admin/journeys',
  title: 'Journeys',
  noun: 'journey',
  plural: 'journeys',
  sectionTable: 'journey_sections',
  itemTable: 'journeys',
  tie: { column: 'name', ascending: true },
  sections: '/api/admin/journey-sections',
  order: '/api/admin/journey-order',
  itemIds: 'journeyIds',
  notEmptyNote: 'Archived ones count too.',
};

/** What it files are places (email_template_places): a coded template has no row of its own. */
export const TEMPLATE_SHELF: EmailShelf = {
  page: '/admin/email-templates',
  title: 'Templates',
  noun: 'template',
  plural: 'templates',
  sectionTable: 'email_template_sections',
  itemTable: 'email_template_places',
  tie: { column: 'id', ascending: true },
  sections: '/api/admin/email-template-sections',
  order: '/api/admin/email-template-order',
  itemIds: 'templateIds',
};

export const ROUTINE_SHELF: EmailShelf = {
  page: '/admin/ask',
  title: 'Routines',
  noun: 'routine',
  plural: 'routines',
  sectionTable: 'pyre_agent_routine_sections',
  itemTable: 'pyre_agent_routines',
  tie: { column: 'created_at', ascending: true },
  sections: '/api/admin/agent-routine-sections',
  order: '/api/admin/agent-routine-order',
  itemIds: 'routineIds',
  owned: true,
};

export const ARTIFACT_SHELF: EmailShelf = {
  page: '/admin/ask',
  title: 'Artifacts',
  noun: 'artifact',
  plural: 'artifacts',
  sectionTable: 'pyre_agent_artifact_sections',
  // Named by the artifact's id; the rows are made as things are filed.
  itemTable: 'pyre_agent_artifact_places',
  tie: { column: 'created_at', ascending: false },
  sections: '/api/admin/agent-artifact-sections',
  order: '/api/admin/agent-artifact-order',
  itemIds: 'artifactIds',
  owned: true,
  unfilesOnDelete: true,
};

/** Every section of a page, in position order; on an owned shelf, `owner`'s. */
export async function loadSections(
  db: SupabaseClient,
  shelf: EmailShelf,
  owner?: string
): Promise<EmailSection[]> {
  const { data, error } = await ownRows(
    db.from(shelf.sectionTable).select(SECTION_COLUMNS),
    shelf,
    owner
  )
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw new Error(`Could not read the ${shelf.noun} sections: ${error.message}`);
  return (data ?? []) as EmailSection[];
}

interface Placed {
  sectionId: string | null;
  sortOrder: number;
}

/** Things as the page shows them; `sections` is already in position order. */
export function inSectionOrder<T extends Placed>(
  items: T[],
  sections: Pick<EmailSection, 'id'>[],
  tie: (a: T, b: T) => number
): T[] {
  const rank = new Map(sections.map((section, index) => [section.id, index]));
  const rankOf = (item: Placed) =>
    item.sectionId === null ? -1 : (rank.get(item.sectionId) ?? -1);
  return [...items].sort((a, b) => rankOf(a) - rankOf(b) || a.sortOrder - b.sortOrder || tie(a, b));
}

/**
 * `named` in its order, with everything else in `current` still behind what
 * it was behind. A page showing only some of a section (a search, archived
 * journeys hidden) sends only what it shows; this keeps the rest in place.
 */
export function keepUnnamed(current: string[], named: string[]): string[] {
  const isNamed = new Set(named);
  const behind = new Map<string | null, string[]>();
  let last: string | null = null;
  for (const id of current) {
    if (isNamed.has(id)) last = id;
    else behind.set(last, [...(behind.get(last) ?? []), id]);
  }
  return [...(behind.get(null) ?? []), ...named.flatMap((id) => [id, ...(behind.get(id) ?? [])])];
}
