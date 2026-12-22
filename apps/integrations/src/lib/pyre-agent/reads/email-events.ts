// The events an email can feature, for Pyre Agent writing a newsletter, a
// journey or a template: the same list the editor's event picker shows (what
// is still to come on Momence's public schedule). The agent puts an event's id
// in an event block; everything the block says comes from Momence.
//
// For anyone who can write one of those emails. Nothing here is private: it is
// what pyresauna.com/events shows. Server-only.

import { canViewPage } from '@/components/admin/adminTools';
import { type EmailEventOption, listEmailEvents } from '@/lib/email/events/source';
import type { AgentRead, ReadError } from './types';

const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 50;
const DESCRIPTION_CAP = 700;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The day it starts in the bathhouse's zone, YYYY-MM-DD. */
const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export function shapeEmailEvents(
  events: EmailEventOption[],
  input: Record<string, unknown>
): Record<string, unknown> | ReadError {
  const words = typeof input.query === 'string' ? input.query.toLowerCase().split(/\s+/) : [];
  const { from, to } = input;
  for (const day of [from, to]) {
    if (day !== undefined && (typeof day !== 'string' || !DATE_RE.test(day))) {
      return { error: 'from and to are YYYY-MM-DD.' };
    }
  }
  const asked = Number(input.limit ?? DEFAULT_LIMIT);
  const limit = asked >= 1 ? Math.min(Math.trunc(asked), MAX_LIMIT) : DEFAULT_LIMIT;
  const found = events.filter(({ details, tags, special }) => {
    const day = dayOf(details.startsAt);
    const text = `${details.title} ${tags.join(' ')} ${details.description}`.toLowerCase();
    return (
      (!input.specialOnly || special) &&
      (typeof from !== 'string' || day >= from) &&
      (typeof to !== 'string' || day <= to) &&
      words.every((word) => text.includes(word))
    );
  });
  return {
    count: found.length,
    events: found.slice(0, limit).map(({ details, tags, special, spotsLeft }) => ({
      eventId: details.id,
      title: details.title,
      day: dayOf(details.startsAt),
      date: details.date,
      time: details.time,
      ...(details.hours && { hoursThatDay: details.hours, durationThatDay: details.duration }),
      location: details.location,
      special,
      tags,
      spotsLeft,
      hasPicture: Boolean(details.imageUrl),
      description:
        details.description.length > DESCRIPTION_CAP
          ? `${details.description.slice(0, DESCRIPTION_CAP)}…`
          : details.description,
      url: details.url,
    })),
    truncated: found.length > limit,
    tagsOnSchedule: [...new Set(events.flatMap((e) => e.tags))],
    notes: [
      'Special events come first, then regular sessions, each soonest first.',
      'Feature one with an event block: { "type": "event", "eventId": <eventId> }. Its picture, title, date, time, description and Book button come from Momence.',
      'Or bring in the next few with a tag, looked up each time the email sends: { "type": "event", "tags": ["Special Event"], "limit": 3 }. With none to show, the block is left out.',
    ],
  };
}

export const emailEventsRead: AgentRead = {
  canRead: (access) =>
    ['/admin/newsletters', '/admin/journeys', '/admin/email-templates'].some((page) =>
      canViewPage(access, page)
    ),
  noAccess:
    'Events for emails are for people with the Newsletters, Journeys or Email Templates page.',
  async read(_db, _reader, input) {
    const events = await listEmailEvents();
    if (!events) return { error: 'Momence could not be reached for the events.', status: 502 };
    return shapeEmailEvents(events, input);
  },
};
