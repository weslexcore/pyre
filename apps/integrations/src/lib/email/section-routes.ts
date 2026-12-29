// The routes that arrange the Newsletters and Journeys pages, for anyone who
// holds the page. A section exists whether or not anything is in it, so an
// empty one can be made first and filled after.
//
// sectionRoutes(shelf):
//   POST   { name }      → { section } 201   (placed last)
//   PATCH  { id, name }  → { section }       (rename; what is in it follows the id)
//   DELETE ?id=<uuid>    → { ok: true }      (refused while anything sits in it,
//                                             unless the shelf unfilesOnDelete)
//
// orderRoute(shelf), one PUT taking either or both shapes:
//   { sectionIds: string[] }                  — the headings, top to bottom
//   { sectionId: string | null, <itemIds> }   — what is under one heading, in
//                                               order, which also files it there
// Whatever a list leaves out keeps its place (keepUnnamed). Only where a thing
// sits changes, never the thing, so its updated_at stands (the tables' triggers).
//
// On an owned shelf (a person's routines, or artifacts) every read and write is kept to the
// caller's own rows (ownRows): another person's section or thing is not found.

import {
  type APIRoute,
  beginDelete,
  beginMutation,
  type Db,
  dbError,
  isUuidParam,
  json,
} from '@/lib/http/route';
import {
  type EmailSection,
  type EmailShelf,
  keepUnnamed,
  SECTION_LIMITS as LIMITS,
  loadSections,
  ownRows,
  SECTION_COLUMNS,
} from './sections';

const BAD_NAME = `name must be 1–${LIMITS.name} characters`;

/** Trimmed name, or null when it isn't a usable section name. */
function readName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= LIMITS.name ? name : null;
}

function taken(sections: EmailSection[], name: string, exceptId?: string): boolean {
  return sections.some((s) => s.id !== exceptId && s.name.toLowerCase() === name.toLowerCase());
}

export function sectionRoutes(shelf: EmailShelf): Record<'POST' | 'PATCH' | 'DELETE', APIRoute> {
  return {
    POST: async ({ cookies, request }) => {
      const ready = await beginMutation(cookies, request, shelf.page);
      if (ready instanceof Response) return ready;
      const { db, email, body } = ready;
      const name = readName(body.name);
      if (!name) return json({ error: BAD_NAME }, 400);

      const sections = await loadSections(db, shelf, email);
      if (taken(sections, name)) {
        return json({ error: `There is already a section called "${name}"` }, 409);
      }
      if (sections.length >= LIMITS.sections) {
        return json({ error: 'That is enough sections' }, 400);
      }
      const last = sections.reduce((max, section) => Math.max(max, section.sort_order), -1);
      const { data, error } = await db
        .from(shelf.sectionTable)
        .insert({ name, sort_order: last + 1, ...(shelf.owned ? { owner_email: email } : {}) })
        .select(SECTION_COLUMNS)
        .single();
      if (error) return dbError(error);
      return json({ section: data }, 201);
    },

    PATCH: async ({ cookies, request }) => {
      const ready = await beginMutation(cookies, request, shelf.page);
      if (ready instanceof Response) return ready;
      const { db, email, body } = ready;
      const { id } = body;
      if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);
      const name = readName(body.name);
      if (!name) return json({ error: BAD_NAME }, 400);

      const sections = await loadSections(db, shelf, email);
      if (!sections.some((s) => s.id === id)) return json({ error: 'Section not found' }, 404);
      if (taken(sections, name, id)) {
        return json({ error: `There is already a section called "${name}"` }, 409);
      }
      const { data, error } = await db
        .from(shelf.sectionTable)
        .update({ name })
        .eq('id', id)
        .select(SECTION_COLUMNS)
        .single();
      if (error) return dbError(error);
      return json({ section: data });
    },

    DELETE: async ({ cookies, request, url }) => {
      const ready = await beginDelete(cookies, request, shelf.page);
      if (ready instanceof Response) return ready;
      const { db, email } = ready;
      const id = url.searchParams.get('id');
      if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);

      const section = (await loadSections(db, shelf, email)).find((s) => s.id === id);
      if (!section) return json({ error: 'Section not found' }, 404);

      if (!shelf.unfilesOnDelete) {
        const { count, error: countError } = await db
          .from(shelf.itemTable)
          .select('id', { count: 'exact', head: true })
          .eq('section_id', id);
        if (countError) return dbError(countError);
        if (count) {
          const what = `${count} ${count === 1 ? shelf.noun : shelf.plural}`;
          const note = shelf.notEmptyNote ? ` ${shelf.notEmptyNote}` : '';
          return json(
            { error: `"${section.name}" still has ${what} in it. Move them out first.${note}` },
            409
          );
        }
      }
      const { error } = await ownRows(
        db.from(shelf.sectionTable).delete().eq('id', id),
        shelf,
        email
      );
      if (error) return dbError(error);
      return json({ ok: true });
    },
  };
}

function uniqueIds(
  value: unknown,
  max: number,
  isId: (id: unknown) => id is string
): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  if (!value.every(isId) || new Set(value).size !== value.length) return null;
  return value;
}

export function orderRoute(
  shelf: EmailShelf,
  isItemId: (id: unknown) => id is string = isUuidParam,
  /** Runs before an order is written, for a page whose items may not have rows yet. */
  prepare?: (db: Db, email: string, itemIds: string[]) => Promise<void>
): APIRoute {
  return async ({ cookies, request }) => {
    const ready = await beginMutation(cookies, request, shelf.page);
    if (ready instanceof Response) return ready;
    const { db, email, body } = ready;

    const hasSections = body.sectionIds !== undefined;
    const hasItems = body[shelf.itemIds] !== undefined;
    if (!hasSections && !hasItems) {
      return json({ error: `Provide sectionIds and/or sectionId + ${shelf.itemIds}` }, 400);
    }
    const sectionIds = hasSections ? uniqueIds(body.sectionIds, LIMITS.sections, isUuidParam) : [];
    if (!sectionIds) {
      return json({ error: 'sectionIds must be a non-empty list of unique UUIDs' }, 400);
    }
    const itemIds = hasItems ? uniqueIds(body[shelf.itemIds], LIMITS.perSection, isItemId) : [];
    if (!itemIds) {
      return json({ error: `${shelf.itemIds} must be a non-empty list of unique ids` }, 400);
    }
    const sectionId = body.sectionId ?? null;
    if (sectionId !== null && !isUuidParam(sectionId)) {
      return json({ error: 'sectionId must be a UUID or null' }, 400);
    }
    const known = (await loadSections(db, shelf, email)).map((section) => section.id);
    if (!sectionIds.every((id) => known.includes(id))) {
      return json({ error: 'Unknown section' }, 400);
    }
    if (sectionId !== null && !known.includes(sectionId)) {
      return json({ error: 'Section not found' }, 404);
    }

    if (hasSections) {
      for (const [index, id] of keepUnnamed(known, sectionIds).entries()) {
        const { error } = await ownRows(
          db.from(shelf.sectionTable).update({ sort_order: index }).eq('id', id),
          shelf,
          email
        );
        if (error) return dbError(error);
      }
    }
    if (hasItems) {
      await prepare?.(db, email, itemIds);
      const inGroup = ownRows(db.from(shelf.itemTable).select('id'), shelf, email);
      const { data, error: readError } = await (sectionId === null
        ? inGroup.is('section_id', null)
        : inGroup.eq('section_id', sectionId)
      )
        .order('sort_order', { ascending: true })
        .order(shelf.tie.column, { ascending: shelf.tie.ascending });
      if (readError) return dbError(readError);
      const current = (data ?? []).map((row) => row.id as string);
      for (const [index, id] of keepUnnamed(current, itemIds).entries()) {
        const { error } = await ownRows(
          db
            .from(shelf.itemTable)
            .update({ section_id: sectionId, sort_order: (index + 1) * 10 })
            .eq('id', id),
          shelf,
          email
        );
        if (error) return dbError(error);
      }
    }
    return json({ ok: true });
  };
}
