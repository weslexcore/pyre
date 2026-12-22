// What the /api/admin/newsletters routes answer with. Client-bundle-safe.

import type { BlockContent } from '@/lib/email/journeys/schema';
import type { EmailSection } from '@/lib/email/sections';
import type { SegmentRules } from './segment-rules';

export type NewsletterStatus = 'draft' | 'sending' | 'sent' | 'cancelled';
export type NewsletterList = 'newsletter' | 'volunteer';
/** Who an issue goes to: a list, or the segment its segmentId names. */
export type NewsletterAudience = NewsletterList | 'segment';

export interface NewsletterDto {
  id: string;
  campaign: string;
  list: NewsletterAudience;
  /** The segment it goes to; null unless list is 'segment'. */
  segmentId: string | null;
  content: BlockContent;
  status: NewsletterStatus;
  sendAfter: string | null;
  sentCount: number;
  suppressedCount: number;
  failedCount: number;
  lastError: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** The section it is filed under; null for the unnamed group. */
  sectionId: string | null;
  /** Its place in that group; 0 until someone places it. */
  sortOrder: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AudienceCount {
  /** Everyone on the list. */
  subscribers: number;
  /** Less those on the suppression list: who an issue would go to. */
  reachable: number;
}

/** A segment of the mailing list, with its size now. */
export interface SegmentDto extends AudienceCount {
  id: string;
  name: string;
  rules: SegmentRules;
  /** How many of them were added by hand. */
  addedByHand: number;
}

export interface SegmentPersonDto {
  id: string;
  email: string;
  name: string;
}

export type PersonStatus = 'subscribed' | 'unsubscribed' | 'bounced' | 'complained';

/** Someone on the mailing list, or on the suppression list, or both. */
export interface PersonDto {
  email: string;
  /** Null for someone who opted out or bounced without ever joining the list. */
  subscriberId: string | null;
  firstName: string;
  lastName: string;
  /** From Momence (lib/mailing-list/from-momence). */
  phone: string | null;
  source: string | null;
  joinedAt: string | null;
  status: PersonStatus;
  leftReason: 'unsubscribe' | 'complaint' | 'bounce' | 'momence' | 'manual' | null;
  /** What reported it; staff:<email> when someone did it on the page. */
  leftVia: string | null;
  leftAt: string | null;
}

/** The columns the Subscribers table sorts by. */
export type PeopleSort =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'joined'
  | 'source'
  | 'status';

export interface PeopleResponse {
  people: PersonDto[];
  /** How many match the filters, over every page. */
  total: number;
  pageSize: number;
  /** Everyone, whatever the filters. */
  counts: Record<PersonStatus, number>;
  segments: SegmentDto[];
}

/** What a segment's rules can choose from. */
export interface SegmentOptions {
  /** Where people joined, the most common first. */
  sources: string[];
  /** Momence's tag names in lower case; null when it can't be asked. */
  tags: string[] | null;
}

export interface NewsletterListResponse {
  /** Newest first; issuesInOrder (./sections) puts them as the page shows them. */
  issues: NewsletterDto[];
  sections: EmailSection[];
  /** Segment names by id, for the issues sent to one. */
  segmentNames: Record<string, string>;
  /** The send job does nothing until the 'newsletter' template is live. */
  templateLive: boolean;
}

export interface NewsletterDetailResponse {
  issue: NewsletterDto;
  audience: Record<NewsletterList, AudienceCount>;
  /** The segments it can be sent to. */
  segments: SegmentDto[];
  /** The name of the one it goes to, which may since have been removed. */
  segmentName: string | null;
  templateLive: boolean;
  /** Sending and cancelling are admin-only. */
  canSend: boolean;
  /** Campaign slugs from the Campaigns tool, for the picker. */
  campaigns: string[];
}

export interface NewsletterPreviewResponse {
  subject: string;
  html: string;
  /** What stops this issue being sent; empty when it can go. */
  problems: string[];
}
