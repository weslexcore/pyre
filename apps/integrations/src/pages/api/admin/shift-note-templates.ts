// Shift note templates (lib/shift-notes/templates): the starting text the
// composer offers. Everyone who holds /admin/shift-notes reads the active
// templates (the composer's picker); admins read every template, archived
// ones included, and are the only ones who create, change, archive, and
// delete them (the Templates panel on /admin/shift-notes). Who wrote and last
// changed a template always comes from the session.
//
//   GET                                         → { templates, canManage }
//   POST   { name, body, sortOrder? }            → { template }        (admins)
//   PATCH  { id, name?, body?, sortOrder?, active? } → { template }    (admins)
//   DELETE ?id=<uuid>                           → { ok: true }        (admins)

import type { APIRoute } from 'astro';
import { SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import { beginDelete, beginMutation, beginRead, dbError, isUuid, json } from '@/lib/http/route';
import {
  isSortOrder,
  normalizeTemplateBody,
  normalizeTemplateName,
  type ShiftNoteTemplateRow,
  sortTemplates,
  TEMPLATE_NAME_MAX,
} from '@/lib/shift-notes/templates';
import { NOTE_BODY_MAX } from '@/lib/shift-notes/validate';

const adminsOnly = () => json({ error: 'Only admins can change shift note templates' }, 403);

export const GET: APIRoute = async ({ cookies }) => {
  const ctx = await beginRead(cookies, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db } = ctx;
  const isAdmin = gate.access.isAdmin;

  let query = db.from('shift_note_templates').select('*');
  if (!isAdmin) query = query.eq('active', true);
  const { data, error } = await query;
  if (error) return dbError(error);

  return json({
    templates: sortTemplates((data ?? []) as ShiftNoteTemplateRow[]),
    canManage: isAdmin,
  });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ctx = await beginMutation(cookies, request, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db, email, body } = ctx;
  if (!gate.access.isAdmin) return adminsOnly();

  const name = normalizeTemplateName(body.name);
  if (!name) return json({ error: `name must be 1–${TEMPLATE_NAME_MAX} characters` }, 400);
  const text = normalizeTemplateBody(body.body);
  if (!text) return json({ error: `body must be 1–${NOTE_BODY_MAX} characters` }, 400);
  if (body.sortOrder !== undefined && !isSortOrder(body.sortOrder)) {
    return json({ error: 'sortOrder must be a whole number' }, 400);
  }

  // A new template goes to the end of the picker unless told otherwise.
  let sortOrder = body.sortOrder as number | undefined;
  if (sortOrder === undefined) {
    const { data: last } = await db
      .from('shift_note_templates')
      .select('sort_order')
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    sortOrder = ((last as { sort_order: number } | null)?.sort_order ?? -1) + 1;
  }

  const { data, error } = await db
    .from('shift_note_templates')
    .insert({ name, body: text, sort_order: sortOrder, created_by: email })
    .select('*')
    .single();
  if (error) return dbError(error);
  return json({ template: data as ShiftNoteTemplateRow }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ctx = await beginMutation(cookies, request, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db, email, body } = ctx;
  if (!gate.access.isAdmin) return adminsOnly();

  if (!isUuid(body.id)) return json({ error: 'id must be a UUID' }, 400);

  const patch: Partial<
    Pick<ShiftNoteTemplateRow, 'name' | 'body' | 'sort_order' | 'active' | 'updated_by'>
  > = {};
  if (body.name !== undefined) {
    const name = normalizeTemplateName(body.name);
    if (!name) return json({ error: `name must be 1–${TEMPLATE_NAME_MAX} characters` }, 400);
    patch.name = name;
  }
  if (body.body !== undefined) {
    const text = normalizeTemplateBody(body.body);
    if (!text) return json({ error: `body must be 1–${NOTE_BODY_MAX} characters` }, 400);
    patch.body = text;
  }
  if (body.sortOrder !== undefined) {
    if (!isSortOrder(body.sortOrder))
      return json({ error: 'sortOrder must be a whole number' }, 400);
    patch.sort_order = body.sortOrder;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') return json({ error: 'active must be a boolean' }, 400);
    patch.active = body.active;
  }
  if (Object.keys(patch).length === 0) return json({ error: 'Nothing to update' }, 400);
  patch.updated_by = email;

  const { data, error } = await db
    .from('shift_note_templates')
    .update(patch)
    .eq('id', body.id)
    .select('*')
    .maybeSingle();
  if (error) return dbError(error);
  if (!data) return json({ error: 'Template not found' }, 404);
  return json({ template: data as ShiftNoteTemplateRow });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ctx = await beginDelete(cookies, request, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db } = ctx;
  if (!gate.access.isAdmin) return adminsOnly();

  const id = url.searchParams.get('id') ?? '';
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);

  // Notes keep no link to the template they started from, so nothing else goes.
  const { error } = await db.from('shift_note_templates').delete().eq('id', id);
  if (error) return dbError(error);
  return json({ ok: true });
};
