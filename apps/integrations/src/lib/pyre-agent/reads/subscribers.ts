// What Pyre Agent reads of /admin/subscribers and /admin/segments, on behalf of
// the person in the conversation: the mailing list a page at a time, one person's
// whole profile, and the segments with how many each holds.
//
// Gated like the page. Unlike the guest reads these name people by their email
// address, which is who someone on the list is, and what a change is made
// against. A phone number comes only with one person's profile. Artifacts can't
// read `subscribers` (../artifact-data): sharing one would share the list.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { normalizeEmail } from '@/lib/email/address';
import type {
  PersonDto,
  PersonProfileResponse,
  PersonStatus,
} from '@/lib/email/newsletter/api-types';
import { journeyMoments } from '@/lib/email/newsletter/journey-steps';
import { describeEvent } from '@/lib/email/newsletter/person-events';
import { loadPersonProfile } from '@/lib/email/newsletter/person-profile';
import { describeSegmentRules, parseSegmentRules } from '@/lib/email/newsletter/segment-rules';
import {
  audienceSize,
  eventTags,
  findSegment,
  isPeopleSort,
  listPeople,
  loadSegments,
  ownTags,
  PEOPLE_PER_PAGE,
  peopleSummary,
} from '@/lib/email/newsletter/segments';
import { fetchTagMap } from '@/lib/momence/host-api';
import { easternStamp } from './email-stats';
import type { AgentRead } from './types';

export const SUBSCRIBERS_HREF = '/admin/subscribers';
export const SEGMENTS_HREF = '/admin/segments';

export const canReadSubscribers = (access: PageAccess) => canViewPage(access, SUBSCRIBERS_HREF);

const NO_ACCESS =
  'The mailing list is on the Subscribers view of Emails, which this person does not hold.';
const STATUSES: readonly PersonStatus[] = ['subscribed', 'unsubscribed', 'bounced', 'complained'];
/** How much of one person's emails and history comes along. */
const RECENT = 25;

const text = (value: unknown, max = 100) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const day = (iso: string | null) => (iso ? easternStamp(iso).slice(0, 10) : null);
const stamp = (iso: string | null) => (iso ? easternStamp(iso) : null);

function shapePerson(person: PersonDto) {
  return {
    email: person.email,
    name: [person.firstName, person.lastName].filter(Boolean).join(' ') || null,
    status: person.status,
    joined: day(person.joinedAt),
    source: person.source,
    lastContacted: day(person.lastContactedAt),
    ...(person.leftAt ? { left: day(person.leftAt), leftReason: person.leftReason } : {}),
  };
}

export function shapeProfile(
  profile: Omit<PersonProfileResponse, 'guestHref' | 'findGuest' | 'canEdit'>
) {
  return {
    person: { ...shapePerson(profile.person), phone: profile.person.phone },
    momenceTags: profile.tags,
    ourTags: profile.ownTags,
    segments: profile.segments.map((segment) => segment.name),
    journeys: profile.journeys.map((journey) => ({
      name: journey.name,
      status: journey.status,
      steps: journeyMoments(journey).map(({ label, at, notes }) => ({
        what: [label, ...notes].join('. '),
        at: stamp(at),
      })),
    })),
    emails: profile.emails.slice(0, RECENT).map((email) => ({
      title: email.title,
      ...(email.from ? { from: email.from } : {}),
      status: email.status,
      sent: stamp(email.sentAt),
      delivered: email.deliveredAt !== null,
      clicked: email.clickedAt !== null,
      ...(email.bouncedAt ? { bounced: true } : {}),
    })),
    emailsTotal: profile.emails.length,
    history: profile.history.slice(0, RECENT).map((event) => {
      const { label, notes } = describeEvent(event);
      return { what: [label, ...notes].join('. '), at: stamp(event.at) };
    }),
    notes: ['Times are Eastern. Opens are not tracked, so go by delivered and clicked.'],
    url: SUBSCRIBERS_HREF,
  };
}

export const subscribersRead: AgentRead = {
  canRead: canReadSubscribers,
  noAccess: NO_ACCESS,
  async read(db, reader, input) {
    if (input.email !== undefined) {
      const email = normalizeEmail(text(input.email, 320));
      const profile = email && (await loadPersonProfile(db, email, reader.access.isAdmin));
      if (!profile) {
        return { error: 'Nobody on the list, or off it, has that address', status: 404 };
      }
      const { memberId, ...rest } = profile;
      return {
        ...shapeProfile(rest),
        ...(memberId !== null && canViewPage(reader.access, '/admin/guests')
          ? { guestUrl: `/admin/guests/${memberId}` }
          : {}),
      };
    }

    const status = text(input.status);
    if (status && status !== 'all' && !STATUSES.includes(status as PersonStatus)) {
      return { error: `status must be all, ${STATUSES.join(', ')}` };
    }
    const wanted = text(input.segment);
    const segments = wanted ? await loadSegments(db) : [];
    const segment = wanted ? findSegment(segments, wanted) : undefined;
    if (wanted && !segment) return { error: noSegment(wanted, segments), status: 404 };
    const sort = text(input.sortBy) || 'joined';
    if (!isPeopleSort(sort)) return { error: 'Unknown sortBy' };
    const page =
      typeof input.page === 'number' && Number.isInteger(input.page) && input.page > 0
        ? input.page
        : 1;
    const { people, total } = await listPeople(db, {
      status: status === 'all' ? null : ((status || 'subscribed') as PersonStatus),
      segmentId: segment?.id ?? null,
      search: text(input.query),
      sort,
      descending: input.order === undefined ? !text(input.sortBy) : input.order === 'desc',
      page: page - 1,
    });
    return {
      total,
      page,
      pages: Math.max(1, Math.ceil(total / PEOPLE_PER_PAGE)),
      people: people.map(shapePerson),
      url: segment ? `${SUBSCRIBERS_HREF}?segment=${segment.id}` : SUBSCRIBERS_HREF,
    };
  },
};

export function noSegment(name: string, segments: { name: string }[]): string {
  return `No segment "${name}"; the segments are ${segments.map((s) => s.name).join(', ') || 'none yet'}`;
}

export const segmentsRead: AgentRead = {
  canRead: canReadSubscribers,
  noAccess: NO_ACCESS,
  async read(db: SupabaseClient, _reader, input) {
    if (input.rules !== undefined) {
      const parsed = parseSegmentRules(input.rules);
      if (!parsed.ok) return { error: parsed.error };
      const size = await audienceSize(db, parsed.rules, null);
      return {
        rules: describeSegmentRules(parsed.rules),
        people: size.subscribers,
        reachable: size.reachable,
      };
    }
    const [segments, { counts, sources }, own, events, momence] = await Promise.all([
      loadSegments(db),
      peopleSummary(db),
      ownTags(db),
      eventTags(db),
      fetchTagMap().then(
        (map) => Object.keys(map).sort(),
        () => null
      ),
    ]);
    return {
      list: counts,
      segments: segments.map((segment) => ({
        id: segment.id,
        name: segment.name,
        rules: segment.rules,
        inWords: describeSegmentRules(segment.rules),
        people: segment.subscribers,
        reachable: segment.reachable,
        addedByHand: segment.addedByHand,
        url: `${SUBSCRIBERS_HREF}?segment=${segment.id}`,
      })),
      canChooseFrom: { sources, ourTags: own, momenceTags: momence, eventTags: events },
      notes: [
        'people is everyone in it on the list; reachable is how many a newsletter would go to, without those who opted out or bounced.',
        ...(momence ? [] : ['Momence could not be asked for its tags.']),
      ],
      url: SEGMENTS_HREF,
    };
  },
};
