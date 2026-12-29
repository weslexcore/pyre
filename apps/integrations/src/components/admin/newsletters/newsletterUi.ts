// Shared bits for the /admin/newsletters islands. Client-bundle-safe.

import type { NewsletterDto, NewsletterList } from '@/lib/email/newsletter/api-types';

export const LIST_LABELS: Record<NewsletterList, string> = {
  newsletter: 'Everyone on the mailing list',
  volunteer: 'Volunteers only',
};

export type StatusTone = 'on' | 'off' | 'test' | 'warn';

/**
 * When a scheduled issue is set to send, or null if it isn't waiting on a time.
 * It stays scheduled until the hourly run picks it up, which can be a while
 * after the time itself.
 */
export function scheduledFor(issue: NewsletterDto): string | null {
  return issue.status === 'sending' && !issue.startedAt && issue.sendAfter
    ? `${fmtWhen(issue.sendAfter)} (Eastern)`
    : null;
}

/** A short status label and the badge tone it shows in. */
export function statusLabel(issue: NewsletterDto): { text: string; tone: StatusTone } {
  switch (issue.status) {
    case 'draft':
      return { text: 'Draft', tone: 'off' };
    case 'sending':
      return { text: scheduledFor(issue) ? 'Scheduled' : 'Sending', tone: 'test' };
    case 'sent':
      return { text: 'Sent', tone: 'on' };
    case 'cancelled':
      return { text: 'Stopped', tone: 'warn' };
  }
}

/** What the list can be narrowed to: each status by its label, or any not sent yet. */
export const ISSUE_FILTERS = [
  'All',
  'Unsent',
  'Draft',
  'Scheduled',
  'Sending',
  'Sent',
  'Stopped',
] as const;
export type IssueFilter = (typeof ISSUE_FILTERS)[number];

export function matchesFilter(issue: NewsletterDto, filter: IssueFilter): boolean {
  const { text } = statusLabel(issue);
  if (filter === 'All') return true;
  if (filter === 'Unsent') return text === 'Draft' || text === 'Scheduled';
  return text === filter;
}

export function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
