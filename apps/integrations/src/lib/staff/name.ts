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
  short_name?: string;
}

/** A row's two parts; a row without them has its full name split at the first space. */
export function namePartsOf(row: NamedRow): { first: string; last: string } {
  if (row.first_name) return { first: row.first_name, last: row.last_name ?? '' };
  const [first = '', ...rest] = row.display_name.trim().split(/\s+/);
  return { first, last: rest.join(' ') };
}

/** The first name alone, for greeting someone. */
export function firstNameOf(row: NamedRow): string {
  return namePartsOf(row).first || row.display_name;
}

/**
 * Roster rows with `short_name` filled in: the first name, plus a last
 * initial for people who share theirs ("Sam", but "Sam L." and "Sam R."), or
 * the full name where the initial is shared too. Pass the whole roster, people
 * off the schedule included: past shifts and notes still name them.
 */
export function withShortNames<Row extends NamedRow>(
  roster: Row[]
): (Row & { short_name: string })[] {
  const withInitial = (row: NamedRow) => {
    const { last } = namePartsOf(row);
    const initial = [...last][0];
    return initial ? `${firstNameOf(row)} ${initial.toUpperCase()}.` : firstNameOf(row);
  };
  const tally = (nameOf: (row: NamedRow) => string) => {
    const counts = new Map<string, number>();
    for (const row of roster) {
      const key = nameOf(row).toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return (row: NamedRow) => (counts.get(nameOf(row).toLowerCase()) ?? 0) > 1;
  };
  const sharesFirst = tally(firstNameOf);
  const sharesInitial = tally(withInitial);
  return roster.map((row) => ({
    ...row,
    short_name: !sharesFirst(row)
      ? firstNameOf(row)
      : sharesInitial(row)
        ? joinName(namePartsOf(row).first, namePartsOf(row).last)
        : withInitial(row),
  }));
}

/**
 * What the schedule and shift notes call someone, for a row that came through
 * withShortNames. Undefined without a row, so a caller can say what to show.
 */
export function shortNameOf(row: NamedRow): string;
export function shortNameOf(row: NamedRow | null | undefined): string | undefined;
export function shortNameOf(row: NamedRow | null | undefined): string | undefined {
  return row ? (row.short_name ?? firstNameOf(row)) : undefined;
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
