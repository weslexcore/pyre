// The sections /admin/newsletters files its issues under, for anyone who
// holds the page. A section exists whether or not anything is in it, so an
// empty one can be made first and filled after.
//
//   POST   { name }      → { section } 201   (placed last)
//   PATCH  { id, name }  → { section }       (rename; issues follow the id)
//   DELETE ?id=<uuid>    → { ok: true }      (refused while issues sit in it)
//
// Ordering, and filing issues, is /api/admin/newsletter-order.

import type { NewsletterSectionDto } from '@/lib/email/newsletter/api-types';
import {
  NEWSLETTER_SECTION_LIMITS as LIMITS,
  loadNewsletterSections,
} from '@/lib/email/newsletter/sections';
import {
  type APIRoute,
  beginDelete,
  beginMutation,
  dbError,
  isUuidParam,
  json,
} from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/newsletters';
const COLUMNS = 'id, name, sort_order';
const BAD_NAME = `name must be 1–${LIMITS.name} characters`;

/** Trimmed name, or null when it isn't a usable section name. */
function readName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= LIMITS.name ? name : null;
}

function taken(sections: NewsletterSectionDto[], name: string, exceptId?: string): boolean {
  return sections.some((s) => s.id !== exceptId && s.name.toLowerCase() === name.toLowerCase());
}

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, body } = ready;
  const name = readName(body.name);
  if (!name) return json({ error: BAD_NAME }, 400);

  const sections = await loadNewsletterSections(db);
  if (taken(sections, name)) {
    return json({ error: `There is already a section called "${name}"` }, 409);
  }
  if (sections.length >= LIMITS.sections) return json({ error: 'That is enough sections' }, 400);

  const last = sections.reduce((max, section) => Math.max(max, section.sort_order), -1);
  const { data, error } = await db
    .from('newsletter_sections')
    .insert({ name, sort_order: last + 1 })
    .select(COLUMNS)
    .single();
  if (error) return dbError(error);
  return json({ section: data }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, body } = ready;
  const { id } = body;
  if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);
  const name = readName(body.name);
  if (!name) return json({ error: BAD_NAME }, 400);

  const sections = await loadNewsletterSections(db);
  if (!sections.some((s) => s.id === id)) return json({ error: 'Section not found' }, 404);
  if (taken(sections, name, id)) {
    return json({ error: `There is already a section called "${name}"` }, 409);
  }
  const { data, error } = await db
    .from('newsletter_sections')
    .update({ name })
    .eq('id', id)
    .select(COLUMNS)
    .single();
  if (error) return dbError(error);
  return json({ section: data });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db } = ready;
  const id = url.searchParams.get('id');
  if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);

  const section = (await loadNewsletterSections(db)).find((s) => s.id === id);
  if (!section) return json({ error: 'Section not found' }, 404);

  const { count, error: countError } = await db
    .from('newsletters')
    .select('id', { count: 'exact', head: true })
    .eq('section_id', id);
  if (countError) return dbError(countError);
  if (count) {
    return json(
      {
        error: `"${section.name}" still has ${count} newsletter${count === 1 ? '' : 's'} in it. Move them out first.`,
      },
      409
    );
  }
  const { error } = await db.from('newsletter_sections').delete().eq('id', id);
  if (error) return dbError(error);
  return json({ ok: true });
};
