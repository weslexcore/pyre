// People, as Pyre Agent names them. An email address never goes to the model
// (the reads swap each for the person's name), so when the model changes a
// field that holds people it can only say who it means — by full name, by a
// first name only one person has, or by staff id (which the schedule reads
// give it) — and the address is looked up here, on the way in. Storage keeps
// its emails; this is the translation at the boundary. Server-only for the
// loader; the matching is pure.

import { listStaff } from '@/lib/auth/access';
import { listAssignable } from '@/lib/boards/people';
import { normalizeEmail } from '@/lib/email/address';
import type { SuggestionKind } from '@/lib/suggestions/types';

/** Someone who can be named: on the roster, active, with an address. */
export interface RosterPerson {
  staffId: string | null;
  email: string;
  name: string;
}

/**
 * The fields of a suggestion that hold a list of people the reviewer chooses
 * (who a task is on, who a message is for), by kind. Who counted or received
 * something is a record of what a note said, not a choice, and is not here.
 */
export const PEOPLE_FIELDS: Partial<Record<SuggestionKind, readonly string[]>> = {
  'board_card.create': ['assigneeEmails'],
  'message.create': ['audienceEmails'],
};

export async function loadRoster(): Promise<RosterPerson[]> {
  const [people, rows] = await Promise.all([listAssignable(), listStaff()]);
  const ids = new Map<string, string>();
  for (const row of rows ?? []) {
    const email = normalizeEmail(row.email);
    if (email && row.id) ids.set(email, String(row.id));
  }
  return people.map((p) => ({
    staffId: ids.get(normalizeEmail(p.email)) ?? null,
    email: p.email,
    name: p.name,
  }));
}

export type Resolved = { ok: true; emails: string[] } | { ok: false; error: string };

/** The roster addresses for a list of names or staff ids, in order, each once. Pure. */
export function resolveRosterPeople(names: unknown, roster: readonly RosterPerson[]): Resolved {
  if (!Array.isArray(names)) {
    return { ok: false, error: 'a people field must be a list of full names or staff ids' };
  }
  const emails: string[] = [];
  for (const raw of names) {
    const wanted = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!wanted) continue;
    const exact = roster.filter(
      (p) =>
        p.staffId?.toLowerCase() === wanted ||
        p.email.toLowerCase() === wanted ||
        p.name.toLowerCase() === wanted
    );
    const byFirst = roster.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === wanted);
    const found = exact.length > 0 ? exact : byFirst;
    if (found.length === 0) return { ok: false, error: `Nobody on the roster is called "${raw}"` };
    if (found.length > 1) {
      return {
        ok: false,
        error:
          exact.length > 1
            ? `More than one person is called "${raw}"; use their staff id`
            : `"${raw}" could be ${found.map((p) => p.name).join(' or ')}; use the full name`,
      };
    }
    const person = found[0] as RosterPerson;
    if (!emails.includes(person.email)) emails.push(person.email);
  }
  return { ok: true, emails };
}

/**
 * The model's changes to a suggestion with each people field it sent turned
 * from names into addresses. Fields it did not send are not looked at.
 */
export async function resolvePeopleFields(
  kind: SuggestionKind,
  changes: Record<string, unknown>,
  roster: () => Promise<RosterPerson[]> = loadRoster
): Promise<{ ok: true; changes: Record<string, unknown> } | { ok: false; error: string }> {
  const fields = (PEOPLE_FIELDS[kind] ?? []).filter((field) => field in changes);
  if (fields.length === 0) return { ok: true, changes };
  const people = await roster();
  const out = { ...changes };
  for (const field of fields) {
    const resolved = resolveRosterPeople(changes[field], people);
    if (!resolved.ok) return { ok: false, error: `${field}: ${resolved.error}` };
    out[field] = resolved.emails;
  }
  return { ok: true, changes: out };
}
