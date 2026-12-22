// Arranging /admin/newsletters, for anyone who holds the page. One PUT taking
// either or both shapes, always the full order, as /api/admin/board-order does:
//
//   { sectionIds: string[] }                      — every heading, top to bottom
//   { sectionId: string | null, newsletterIds }   — every issue under one heading,
//                                                   which also files them there
//
// Only where an issue sits changes, never its words, so any issue can be moved,
// sent or not, and its updated_at stands (the newsletters trigger).

import {
  NEWSLETTER_SECTION_LIMITS as LIMITS,
  loadNewsletterSections,
} from '@/lib/email/newsletter/sections';
import { type APIRoute, beginMutation, dbError, isUuidParam, json } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/newsletters';

function uniqueUuids(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  if (!value.every(isUuidParam) || new Set(value).size !== value.length) return null;
  return value;
}

export const PUT: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, body } = ready;

  const hasSections = body.sectionIds !== undefined;
  const hasIssues = body.newsletterIds !== undefined;
  if (!hasSections && !hasIssues) {
    return json({ error: 'Provide sectionIds and/or sectionId + newsletterIds' }, 400);
  }
  const sectionIds = hasSections ? uniqueUuids(body.sectionIds, LIMITS.sections) : [];
  if (!sectionIds) {
    return json({ error: 'sectionIds must be a non-empty list of unique UUIDs' }, 400);
  }
  const newsletterIds = hasIssues ? uniqueUuids(body.newsletterIds, LIMITS.perSection) : [];
  if (!newsletterIds) {
    return json({ error: 'newsletterIds must be a non-empty list of unique UUIDs' }, 400);
  }
  const sectionId = body.sectionId ?? null;
  if (sectionId !== null && !isUuidParam(sectionId)) {
    return json({ error: 'sectionId must be a UUID or null' }, 400);
  }
  const known = new Set((await loadNewsletterSections(db)).map((section) => section.id));
  if (!sectionIds.every((id) => known.has(id))) return json({ error: 'Unknown section' }, 400);
  if (sectionId !== null && !known.has(sectionId)) {
    return json({ error: 'Section not found' }, 404);
  }

  for (const [index, id] of sectionIds.entries()) {
    const { error } = await db
      .from('newsletter_sections')
      .update({ sort_order: index })
      .eq('id', id);
    if (error) return dbError(error);
  }
  for (const [index, id] of newsletterIds.entries()) {
    const { error } = await db
      .from('newsletters')
      .update({ section_id: sectionId, sort_order: (index + 1) * 10 })
      .eq('id', id);
    if (error) return dbError(error);
  }
  return json({ ok: true });
};
