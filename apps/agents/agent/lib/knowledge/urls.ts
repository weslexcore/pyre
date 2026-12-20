// Links back into the staff dashboard (the integrations app) for every
// knowledge hit, so an answer can cite the page it came from. The base is
// the dashboard's origin; the path shapes mirror the dashboard's routes.

const DEFAULT_SITE_URL = 'https://integrations.pyresauna.com';

export function siteUrl(path: string): string {
  const base = (process.env.KNOWLEDGE_SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
  return `${base}${path}`;
}

/** /admin/sops/<slug>, with an optional #section anchor. */
export function sopUrl(slug: string, anchor?: string | null): string {
  return siteUrl(`/admin/sops/${slug}${anchor ? `#${anchor}` : ''}`);
}

export const WATER_LOG_URL_PATH = '/admin/water';
export const SCHEDULE_URL_PATH = '/admin/schedule';

/**
 * The schedule board, opened on the week holding `date` (YYYY-MM-DD) when one
 * is given, and with a shift, scrolled to that shift and ringed.
 */
export function scheduleUrl(date?: string | null, shiftId?: string | null): string {
  if (!date) return siteUrl(SCHEDULE_URL_PATH);
  const week = `${SCHEDULE_URL_PATH}?view=week&date=${date}`;
  return siteUrl(shiftId ? `${week}&shift=${shiftId}` : week);
}
export const SHIFT_NOTES_URL_PATH = '/admin/shift-notes';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The shift notes log, scrolled to one note when its id is given. */
export function shiftNoteUrl(noteId?: string | null): string {
  return siteUrl(
    noteId && UUID_RE.test(noteId) ? `${SHIFT_NOTES_URL_PATH}#note-${noteId}` : SHIFT_NOTES_URL_PATH
  );
}

export function incidentUrl(id: string): string {
  return siteUrl(`/admin/incidents/${id}`);
}
