// Shift note templates: admin-written starting text for a note (an
// end-of-night count, an opening checklist). The composer offers the active
// ones; picking one fills the note's text, which the writer completes and
// posts as an ordinary note. Request-body normalization shared by the route
// and the islands. Client-bundle-safe: no db/env imports.

import { NOTE_BODY_MAX } from './validate';

/** Matches the shift_note_templates name check constraint. */
export const TEMPLATE_NAME_MAX = 120;

/** Where the islands read the templates (GET; admins also write here). */
export const SHIFT_NOTE_TEMPLATES_URL = '/api/admin/shift-note-templates';

/** A template as the database holds it. */
export interface ShiftNoteTemplateRow {
  id: string;
  name: string;
  body: string;
  sort_order: number;
  active: boolean;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Trimmed template name, or null when it's not a usable string. */
export function normalizeTemplateName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > TEMPLATE_NAME_MAX) return null;
  return name;
}

/**
 * A template's body, or null when it's not usable. Kept as written apart from
 * trailing whitespace: leading indentation and blank lines are part of the
 * shape the writer fills in.
 */
export function normalizeTemplateBody(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const body = value.replace(/\s+$/, '');
  if (!body.trim() || body.length > NOTE_BODY_MAX) return null;
  return body;
}

/** A picker position: a whole number, small enough for the column. */
export function isSortOrder(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= 1_000_000;
}

/** The order the picker and the admin list show templates in. */
export function sortTemplates<T extends Pick<ShiftNoteTemplateRow, 'sort_order' | 'name'>>(
  templates: readonly T[]
): T[] {
  return [...templates].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

/**
 * What picking a template does to the draft: an empty draft takes the
 * template; a draft with words in it keeps them, with the template below.
 */
export function applyTemplate(draft: string, template: Pick<ShiftNoteTemplateRow, 'body'>): string {
  if (!draft.trim()) return template.body;
  return `${draft.replace(/\s+$/, '')}\n\n${template.body}`.slice(0, NOTE_BODY_MAX);
}
