// How the Subscribers table and a person's profile put someone into words.

import type { PersonDto, PersonStatus } from '@/lib/email/newsletter/api-types';

export const STATUS_LABELS: Record<PersonStatus, string> = {
  subscribed: 'Subscribed',
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  complained: 'Marked as spam',
};

export function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function howTheyLeft({ leftReason, leftVia, leftAt }: PersonDto): string {
  const by = leftVia?.startsWith('staff:') ? ` by ${leftVia.slice('staff:'.length)}` : '';
  const how = {
    unsubscribe: 'Unsubscribed',
    manual: `Unsubscribed${by || ' by staff'}`,
    momence: 'Opted out in Momence',
    bounce: 'Their address bounced',
    complaint: 'Marked an email as spam',
  }[leftReason ?? 'unsubscribe'];
  return leftAt ? `${how}, ${fmtDay(leftAt)}` : how;
}
