// Changes to the mailing list and its segments, as Pyre Agent proposes them:
// people added, edited, tagged or unsubscribed, and segments made, changed or
// deleted. Checked against the live list and the asker's access, and stored as
// the calls the Subscribers and Segments pages make, so the routes' own rules
// (admins edit details, a scheduled issue holds its segment) apply again.
// People are named by email address; ids are looked up here. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { emailOf, phoneOf } from '@/lib/boards/validate';
import type { SegmentDto } from '@/lib/email/newsletter/api-types';
import {
  describeSegmentRules,
  parseSegmentRules,
  SEGMENT_LIMITS,
  type SegmentRules,
} from '@/lib/email/newsletter/segment-rules';
import {
  audienceSize,
  findPerson,
  findSegment,
  loadSegments,
  matchingIds,
  segmentInUse,
} from '@/lib/email/newsletter/segments';
import { noSegment, SEGMENTS_HREF, SUBSCRIBERS_HREF } from './reads/subscribers';
import type { ActionKind, ApplyStep } from './types';

const API = '/api/admin/subscribers';
const PERSON_API = `${API}/person`;
const TAGS_API = `${API}/tags`;
const UNSUBSCRIBE_API = `${API}/unsubscribe`;
const SEGMENTS_API = `${API}/segments`;
const SEGMENT_PEOPLE_API = `${API}/segment-people`;

/** The only calls each kind may replay. */
export const SUBSCRIBER_STEPS = {
  'subscriber.add': new Set([`POST ${API}`]),
  'subscriber.change': new Set([`PATCH ${PERSON_API}`, `PATCH ${TAGS_API}`]),
  'subscriber.unsubscribe': new Set([`POST ${UNSUBSCRIBE_API}`]),
  'segment.create': new Set([`POST ${SEGMENTS_API}`]),
  'segment.change': new Set([`PATCH ${SEGMENTS_API}`, `PATCH ${SEGMENT_PEOPLE_API}`]),
  'segment.remove': new Set([`DELETE ${SEGMENTS_API}`]),
} as const satisfies Partial<Record<ActionKind, ReadonlySet<string>>>;

export type SubscriberKind = keyof typeof SUBSCRIBER_STEPS;

export const segmentHref = (id: string) => `${SUBSCRIBERS_HREF}?segment=${id}`;

/** Added or unsubscribed in one proposal: each is shown by address. */
const MAX_ONE_BY_ONE = 20;
/** Named by address in one proposal; more go by segment or rules. */
const MAX_NAMED = 100;
const MAX_SHOWN = 20;
const MAX_TAGS = 20;
const TAG_MAX = 60;
const NAME_MAX = 100;

type Checked =
  | {
      ok: true;
      proposal: {
        summary: string;
        details: string[];
        steps: ApplyStep[];
        target?: { label: string; href: string };
      };
    }
  | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const text = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const LIST = { label: 'Subscribers', href: SUBSCRIBERS_HREF };

function shown(lines: string[]): string[] {
  return lines.length > MAX_SHOWN
    ? [...lines.slice(0, MAX_SHOWN), `and ${lines.length - MAX_SHOWN} more`]
    : lines;
}

/** Addresses in lower case, each once; or what is wrong with one. */
function readEmails(
  value: unknown,
  max: number
): { ok: true; emails: string[] } | { ok: false; error: string } {
  const emails: string[] = [];
  for (const raw of list(value)) {
    const email = emailOf(raw);
    if (!email) return fail(`"${text(raw)}" is not an email address`);
    if (!emails.includes(email)) emails.push(email);
  }
  return emails.length > max ? fail(`At most ${max} people at a time`) : { ok: true, emails };
}

/** The subscriber ids of these addresses, all of which have to be on the list. */
async function idsOf(
  db: SupabaseClient,
  emails: string[]
): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }> {
  if (emails.length === 0) return { ok: true, ids: [] };
  const { data, error } = await db
    .from('newsletter_subscribers')
    .select('id, email')
    .in('email', emails);
  if (error) throw new Error(`Could not read the subscribers: ${error.message}`);
  const byEmail = new Map((data ?? []).map((row) => [row.email as string, row.id as string]));
  const missing = emails.filter((email) => !byEmail.has(email));
  if (missing.length > 0) return fail(`Not on the mailing list: ${missing.join(', ')}`);
  return { ok: true, ids: emails.map((email) => byEmail.get(email) as string) };
}

const chunks = (ids: string[]): string[][] =>
  Array.from({ length: Math.ceil(ids.length / SEGMENT_LIMITS.addAtOnce) }, (_, i) =>
    ids.slice(i * SEGMENT_LIMITS.addAtOnce, (i + 1) * SEGMENT_LIMITS.addAtOnce)
  );

function readTags(value: unknown): string[] | null {
  const tags = [...new Set(list(value).map((tag) => text(tag).toLowerCase()))];
  return tags.length <= MAX_TAGS && tags.every((tag) => tag && tag.length <= TAG_MAX) ? tags : null;
}

/** { people: [{ email, firstName?, lastName?, phone? }] } */
async function checkAdd(db: SupabaseClient, input: Record<string, unknown>): Promise<Checked> {
  const asked = list(input.people).map((raw) => (raw ?? {}) as Record<string, unknown>);
  const read = readEmails(
    asked.map((person) => person.email),
    MAX_ONE_BY_ONE
  );
  if (!read.ok) return read;
  if (read.emails.length === 0) return fail('Give the people to add, each with an email');
  const steps: ApplyStep[] = [];
  const details: string[] = [];
  for (const email of read.emails) {
    const known = await findPerson(db, email);
    if (known && known.status !== 'subscribed') {
      return fail(`${email} opted out of our email, or it bounced, so they can't be added`);
    }
    if (known) return fail(`${email} is already on the list`);
    const person = asked.find((one) => emailOf(one.email) === email) ?? {};
    const firstName = text(person.firstName).slice(0, NAME_MAX);
    const lastName = text(person.lastName).slice(0, NAME_MAX);
    const phone = text(person.phone);
    if (phone && !phoneOf(phone)) return fail(`"${phone}" is not a phone number`);
    steps.push({ method: 'POST', path: API, body: { email, firstName, lastName, phone } });
    details.push([`${firstName} ${lastName}`.trim(), email, phone].filter(Boolean).join(', '));
  }
  return {
    ok: true,
    proposal: {
      summary:
        steps.length === 1
          ? `Add ${read.emails[0]} to the mailing list`
          : `Add ${people(steps.length)} to the mailing list`,
      details: [...details, 'They get the welcome email, as after signing up on the website'],
      steps,
      target: LIST,
    },
  };
}

/** Who a tag goes to: people by address, everyone in a segment, or everyone matching rules. */
async function readTarget(
  db: SupabaseClient,
  input: Record<string, unknown>
): Promise<
  { ok: true; ids: string[]; emails: string[]; who: string } | { ok: false; error: string }
> {
  const ways = [input.people, input.segment, input.rules].filter((way) => way !== undefined);
  if (ways.length !== 1) return fail('Say who with one of people, segment or rules');
  if (input.people !== undefined) {
    const read = readEmails(input.people, MAX_NAMED);
    if (!read.ok) return read;
    if (read.emails.length === 0) return fail('people is empty');
    const found = await idsOf(db, read.emails);
    if (!found.ok) return found;
    const { emails } = read;
    return { ...found, emails, who: emails.length === 1 ? emails[0] : people(emails.length) };
  }
  let rules: SegmentRules = {};
  let segment: SegmentDto | undefined;
  if (input.segment !== undefined) {
    const segments = await loadSegments(db);
    segment = findSegment(segments, text(input.segment));
    if (!segment) return fail(noSegment(text(input.segment), segments));
    rules = segment.rules;
  } else {
    const parsed = parseSegmentRules(input.rules);
    if (!parsed.ok) return parsed;
    rules = parsed.rules;
  }
  const ids = await matchingIds(db, rules, segment?.id ?? null);
  if (ids.length === 0) return fail('Nobody matches that');
  const which = segment ? `in ${segment.name} now` : describeSegmentRules(rules).join('; ');
  return { ok: true, ids, emails: [], who: `${people(ids.length)} (${which})` };
}

/**
 * { people: emails | segment | rules, addTags?, removeTags? }, and for one person
 * { firstName?, lastName?, phone? }
 */
async function checkChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  const target = await readTarget(db, input);
  if (!target.ok) return target;
  const add = readTags(input.addTags);
  const remove = readTags(input.removeTags);
  if (!add || !remove) {
    return fail(`At most ${MAX_TAGS} tags at a time, each of 1–${TAG_MAX} characters`);
  }
  const steps: ApplyStep[] = [];
  const details: string[] = [];

  const fields: Record<string, string> = {};
  for (const [key, label] of [
    ['firstName', 'First name'],
    ['lastName', 'Last name'],
    ['phone', 'Phone'],
  ] as const) {
    if (input[key] === undefined) continue;
    const value = text(input[key]).slice(0, NAME_MAX);
    if (key === 'phone' && value && !phoneOf(value)) {
      return fail(`"${value}" is not a phone number`);
    }
    fields[key] = value;
    details.push(value ? `${label}: ${value}` : `Empty ${label.toLowerCase()}`);
  }
  if (Object.keys(fields).length > 0) {
    if (!access.isAdmin) return fail("Only an admin can edit someone's name or phone number");
    if (target.emails.length !== 1) {
      return fail('Names and phone numbers are edited for one person at a time');
    }
    steps.push({ method: 'PATCH', path: PERSON_API, body: { email: target.emails[0], ...fields } });
  }
  if (add.length + remove.length > 0) {
    if (add.length > 0) details.push(`Add tags: ${add.join(', ')}`);
    if (remove.length > 0) details.push(`Remove tags: ${remove.join(', ')}`);
    for (const ids of chunks(target.ids)) {
      steps.push({ method: 'PATCH', path: TAGS_API, body: { ids, add, remove } });
    }
  }
  if (steps.length === 0) {
    return fail('Nothing to change: give addTags, removeTags, firstName, lastName or phone');
  }
  return {
    ok: true,
    proposal: {
      summary: `${Object.keys(fields).length > 0 ? 'Edit' : 'Tag'} ${target.who}`.slice(0, 300),
      details: [...details, ...(target.emails.length > 1 ? shown(target.emails) : [])],
      steps,
      target: LIST,
    },
  };
}

/** { people: emails } */
async function checkUnsubscribe(
  db: SupabaseClient,
  input: Record<string, unknown>
): Promise<Checked> {
  const read = readEmails(input.people, MAX_ONE_BY_ONE);
  if (!read.ok) return read;
  const { emails } = read;
  if (emails.length === 0) return fail('Give the people to unsubscribe, by email');
  for (const email of emails) {
    const known = await findPerson(db, email);
    if (!known) return fail(`${email} is not on the mailing list`);
    if (known.status !== 'subscribed') return fail(`${email} already gets no email from us`);
  }
  return {
    ok: true,
    proposal: {
      summary: `Unsubscribe ${emails.length === 1 ? emails[0] : people(emails.length)}`,
      details: [
        ...(emails.length > 1 ? emails : []),
        "They stop getting newsletters and journeys, and this can't be undone here",
      ],
      steps: emails.map((email) => ({ method: 'POST', path: UNSUBSCRIBE_API, body: { email } })),
      target: LIST,
    },
  };
}

function readSegmentName(
  value: unknown,
  segments: SegmentDto[],
  except?: string
): { ok: true; name: string } | { ok: false; error: string } {
  const name = text(value);
  if (!name || name.length > SEGMENT_LIMITS.name) {
    return fail(`A segment needs a name of up to ${SEGMENT_LIMITS.name} characters`);
  }
  const taken = findSegment(segments, name);
  return taken && taken.id !== except
    ? fail(`There is already a segment called "${taken.name}"`)
    : { ok: true, name };
}

/** The rules in words, and how many they match now. */
async function rulesInWords(
  db: SupabaseClient,
  rules: SegmentRules,
  segmentId: string | null
): Promise<string[]> {
  const size = await audienceSize(db, rules, segmentId);
  return [
    ...describeSegmentRules(rules),
    `${people(size.subscribers)} now; a newsletter would reach ${size.reachable}`,
  ];
}

/** { name, rules?, people?: emails } */
async function checkSegmentCreate(
  db: SupabaseClient,
  input: Record<string, unknown>
): Promise<Checked> {
  const named = readSegmentName(input.name, await loadSegments(db));
  if (!named.ok) return named;
  const parsed = parseSegmentRules(input.rules ?? {});
  if (!parsed.ok) return parsed;
  const read = readEmails(input.people, MAX_NAMED);
  if (!read.ok) return read;
  const found = await idsOf(db, read.emails);
  if (!found.ok) return found;
  const { rules } = parsed;
  const hasRules = Object.keys(rules).length > 0;
  if (!hasRules && found.ids.length === 0) return fail('A segment needs rules, people, or both');
  return {
    ok: true,
    proposal: {
      summary: `New segment: ${named.name}`,
      details: [
        ...(hasRules ? await rulesInWords(db, rules, null) : []),
        ...(read.emails.length > 0
          ? [`Added by hand: ${people(read.emails.length)}`, ...shown(read.emails)]
          : []),
      ],
      steps: [
        {
          method: 'POST',
          path: SEGMENTS_API,
          body: { name: named.name, rules, subscriberIds: found.ids },
        },
      ],
      target: { label: named.name, href: SEGMENTS_HREF },
    },
  };
}

/** { segment, name?, rules?, addPeople?: emails, removePeople?: emails } */
async function checkSegmentChange(
  db: SupabaseClient,
  input: Record<string, unknown>
): Promise<Checked> {
  const segments = await loadSegments(db);
  const segment = findSegment(segments, text(input.segment));
  if (!segment) return fail(noSegment(text(input.segment), segments));
  const body: Record<string, unknown> = {};
  const details: string[] = [];
  let { name } = segment;
  if (input.name !== undefined) {
    const named = readSegmentName(input.name, segments, segment.id);
    if (!named.ok) return named;
    if (named.name !== segment.name) {
      name = named.name;
      body.name = name;
      details.push(`Rename to "${name}"`);
    }
  }
  if (input.rules !== undefined) {
    const parsed = parseSegmentRules(input.rules);
    if (!parsed.ok) return parsed;
    const before = describeSegmentRules(segment.rules);
    if (describeSegmentRules(parsed.rules).join() !== before.join()) {
      body.rules = parsed.rules;
      details.push(`Rules were: ${before.join('; ') || 'none'}`);
      details.push(...(await rulesInWords(db, parsed.rules, segment.id)));
    }
  }
  const adding = readEmails(input.addPeople, MAX_NAMED);
  if (!adding.ok) return adding;
  const removing = readEmails(input.removePeople, MAX_NAMED);
  if (!removing.ok) return removing;
  const add = await idsOf(db, adding.emails);
  if (!add.ok) return add;
  const remove = await idsOf(db, removing.emails);
  if (!remove.ok) return remove;

  const steps: ApplyStep[] = [];
  if (Object.keys(body).length > 0) {
    steps.push({ method: 'PATCH', path: SEGMENTS_API, body: { id: segment.id, ...body } });
  }
  if (add.ids.length + remove.ids.length > 0) {
    steps.push({
      method: 'PATCH',
      path: SEGMENT_PEOPLE_API,
      body: { segmentId: segment.id, add: add.ids, remove: remove.ids },
    });
    if (add.ids.length > 0) details.push('Add by hand:', ...shown(adding.emails));
    if (remove.ids.length > 0) {
      details.push('No longer added by hand (rules may still match them):');
      details.push(...shown(removing.emails));
    }
  }
  if (steps.length === 0) return fail('That would not change anything');
  if (body.rules !== undefined || add.ids.length + remove.ids.length > 0) {
    const inUse = await segmentInUse(db, segment.id, 'edit');
    if (inUse) return fail(inUse);
  }
  return {
    ok: true,
    proposal: {
      summary: `Change the segment ${segment.name}`,
      details,
      steps,
      target: { label: name, href: segmentHref(segment.id) },
    },
  };
}

/** { segment } */
async function checkSegmentRemove(
  db: SupabaseClient,
  input: Record<string, unknown>
): Promise<Checked> {
  const segments = await loadSegments(db);
  const segment = findSegment(segments, text(input.segment));
  if (!segment) return fail(noSegment(text(input.segment), segments));
  const inUse = await segmentInUse(db, segment.id, 'remove');
  if (inUse) return fail(inUse);
  return {
    ok: true,
    proposal: {
      summary: `Delete the segment ${segment.name}`,
      details: [`The ${people(segment.subscribers)} in it stay on the mailing list`],
      steps: [{ method: 'DELETE', path: SEGMENTS_API, query: { id: segment.id }, body: {} }],
      target: { label: 'Segments', href: SEGMENTS_HREF },
    },
  };
}

export async function checkSubscriberAction(
  db: SupabaseClient,
  access: PageAccess,
  kind: SubscriberKind,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canViewPage(access, SUBSCRIBERS_HREF)) {
    return fail('This person does not hold the Subscribers page, so they cannot change the list');
  }
  switch (kind) {
    case 'subscriber.add':
      return checkAdd(db, input);
    case 'subscriber.change':
      return checkChange(db, access, input);
    case 'subscriber.unsubscribe':
      return checkUnsubscribe(db, input);
    case 'segment.create':
      return checkSegmentCreate(db, input);
    case 'segment.change':
      return checkSegmentChange(db, input);
    case 'segment.remove':
      return checkSegmentRemove(db, input);
  }
}
