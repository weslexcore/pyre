// Shift note templates: admin-written starting text for a note (an
// end-of-night count, an opening checklist). The composer offers the active
// ones; picking one fills the note's text, which the writer completes and
// posts as an ordinary note. Picking another swaps it in, and "No template"
// clears the note. Request-body normalization shared by the route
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
 * The text a note starts from with `template` chosen in the composer: the
 * template's body, or nothing for "No template". Switching templates
 * replaces the draft with this, so going back to "No template" clears it.
 */
export function templateText(template: Pick<ShiftNoteTemplateRow, 'body'> | null): string {
  return template?.body ?? '';
}

/**
 * Whether the draft holds writing that switching templates would throw away:
 * anything other than the chosen template's own text (or, with none chosen,
 * anything at all). Whitespace at the ends doesn't count.
 */
export function draftEdited(
  draft: string,
  template: Pick<ShiftNoteTemplateRow, 'body'> | null
): boolean {
  return draft.trim() !== templateText(template).trim();
}
