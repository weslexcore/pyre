// Filters a link can ask a page to open with: /admin/lost-found?filter=due_for_donation,
// /admin/schedule?view=week&date=2026-12-21&people=Sam,Casey. Each page reads
// its own params once it mounts (after hydration, so the server's markup and
// the first client render agree) and sets the same state its filter controls
// do, so the person sees the controls set and can change them.
//
// People are named, not identified: whoever writes the link (Pyre Agent, a
// person) knows names, and the page knows who they are. Pure.

/** A comma-separated param as a list: trimmed, without blanks or repeats, capped. */
export function listParam(params: URLSearchParams, key: string, max = 12): string[] {
  const values = params
    .getAll(key)
    .flatMap((value) => value.split(','))
    .map((value) => value.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return [...new Set(values)].slice(0, max);
}

const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The people a link names, as the page's own keys. A name matches someone's
 * whole name, their first name, or the start of their name when it runs past
 * the first name ("Sam R"); a key (an id, an email) matches itself. A first
 * name two people share picks both: the person can narrow it on the page.
 */
export function matchPeople<T>(
  wanted: readonly string[],
  people: readonly T[],
  keyOf: (person: T) => string,
  nameOf: (person: T) => string | null | undefined
): string[] {
  const keys: string[] = [];
  for (const raw of wanted) {
    const want = fold(raw);
    if (!want) continue;
    for (const person of people) {
      const key = keyOf(person);
      const name = fold(nameOf(person) ?? '');
      const hit =
        fold(key) === want ||
        name === want ||
        name.split(' ')[0] === want ||
        (want.includes(' ') && name.startsWith(want));
      if (hit && !keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}
