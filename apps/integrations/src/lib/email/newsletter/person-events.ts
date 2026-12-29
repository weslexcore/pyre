// The history in someone's profile, in words. Pure, for the island.

import { formatPhone, phoneOf } from '@/lib/boards/validate';
import type { PersonDto, PersonEventDto } from './api-types';
import { sourceLabel } from './segment-rules';

const FIELDS: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  phone: 'Phone',
};

const LEFT: Record<NonNullable<PersonDto['leftReason']>, string> = {
  unsubscribe: 'Unsubscribed',
  manual: 'Unsubscribed by staff',
  momence: 'Opted out in Momence',
  bounce: 'Their address bounced',
  complaint: 'Marked an email as spam',
};

export interface EventWords {
  label: string;
  /** What changed, a line each. */
  notes: string[];
  tone: 'plain' | 'good' | 'bad';
}

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function describeEvent({ kind, detail, actor }: PersonEventDto): EventWords {
  const by = actor ? ` by ${actor}` : '';
  switch (kind) {
    case 'joined':
      return { label: `Subscribed: ${sourceLabel(text(detail.source))}`, notes: [], tone: 'good' };
    case 'removed':
      return { label: `Taken off the list${by}`, notes: [], tone: 'bad' };
    case 'edited':
      return {
        // Nothing but the page and Momence changes a name or a number.
        label: `Details changed${by || ' in Momence'}`,
        notes: Object.entries(detail).map(([field, change]) => {
          const { from, to } = (change ?? {}) as { from?: unknown; to?: unknown };
          return `${FIELDS[field] ?? field}: ${shown(field, from)} → ${shown(field, to)}`;
        }),
        tone: 'plain',
      };
    case 'tags': {
      const added = list(detail.added);
      const removed = list(detail.removed);
      return {
        label: detail.own ? `Tags changed${by}` : 'Tags changed in Momence',
        notes: [
          ...(added.length > 0 ? [`Added: ${added.join(', ')}`] : []),
          ...(removed.length > 0 ? [`Removed: ${removed.join(', ')}`] : []),
        ],
        tone: 'plain',
      };
    }
    case 'opted_out': {
      const via = text(detail.via);
      const staff = via.startsWith('staff:') ? via.slice('staff:'.length) : '';
      return {
        label: staff
          ? `Unsubscribed by ${staff}`
          : (LEFT[detail.reason as keyof typeof LEFT] ?? 'Unsubscribed'),
        notes: [],
        tone: 'bad',
      };
    }
    case 'opted_in':
      return { label: `Can be emailed again${by}`, notes: [], tone: 'good' };
  }
}

function shown(field: string, value: unknown): string {
  const given = text(value);
  if (!given) return 'none';
  return field === 'phone' ? formatPhone(phoneOf(given) ?? given) : given;
}
