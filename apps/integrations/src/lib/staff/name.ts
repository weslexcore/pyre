// A staff member's name in its two parts. People edit first_name and
// last_name; the database keeps display_name as "first last" (the
// staff_sync_names trigger), which is what the rest of the dashboard shows.
// Client-bundle-safe.

/** Matches what a roster row has always allowed for the whole name. */
export const MAX_NAME_LENGTH = 60;

export function joinName(first: string, last: string): string {
  return `${first.trim()} ${last.trim()}`.trim();
}

interface NamedRow {
  display_name: string;
  first_name?: string;
  last_name?: string;
}

/** A row's two parts; a row without them has its full name split at the first space. */
export function namePartsOf(row: NamedRow): { first: string; last: string } {
  if (row.first_name) return { first: row.first_name, last: row.last_name ?? '' };
  const [first = '', ...rest] = row.display_name.trim().split(/\s+/);
  return { first, last: rest.join(' ') };
}

/**
 * The first name alone: how the schedule, shift notes and greetings name
 * someone. Undefined without a row, so a caller can say what to show instead.
 */
export function firstNameOf(row: NamedRow): string;
export function firstNameOf(row: NamedRow | null | undefined): string | undefined;
export function firstNameOf(row: NamedRow | null | undefined): string | undefined {
  return row ? namePartsOf(row).first || row.display_name : undefined;
}

export type ParsedName = { ok: true; first: string; last: string } | { ok: false; error: string };

/** Validates a submitted name: a first name, an optional last name. */
export function parseName(firstName: unknown, lastName: unknown): ParsedName {
  const clean = (value: unknown) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  const first = clean(firstName);
  const last = clean(lastName);
  if (!first) return { ok: false, error: 'First name is required' };
  if (joinName(first, last).length > MAX_NAME_LENGTH) {
    return { ok: false, error: `Name must be ${MAX_NAME_LENGTH} characters or fewer` };
  }
  return { ok: true, first, last };
}
