// What the /api/admin/newsletters routes answer with. Client-bundle-safe.

import type { StepEventDto } from '@/lib/email/journeys/api-types';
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
  /** The last email that went out to them, of any kind. */
  lastContactedAt: string | null;
  status: PersonStatus;
  leftReason: 'unsubscribe' | 'complaint' | 'bounce' | 'momence' | 'manual' | null;
  /** What reported it; staff:<email> when someone did it on the page. */
  leftVia: string | null;
  leftAt: string | null;
}

/** One email in someone's profile. Times are null for what hasn't been reported. */
export interface PersonEmailDto {
  id: string;
  /** Its subject where the send log has it, else what kind of email it is. */
  title: string;
  /** Newsletter, or the journey or template it came from; null when that is the title. */
  from: string | null;
  status: 'sent' | 'skipped' | 'suppressed' | 'failed' | 'pending';
  error: string | null;
  sentAt: string;
  deliveredAt: string | null;
  openedAt: string | null;
  clickedAt: string | null;
  bouncedAt: string | null;
  /** It went out, and this viewer may read it. */
  viewable: boolean;
}

export interface PersonJourneyDto {
  id: string;
  name: string;
  status: 'active' | 'completed' | 'exited';
  /** Why they left it early, in words. */
  exitReason: string | null;
  enrolledAt: string;
  endedAt: string | null;
  /** What happened at each step, oldest first. Empty for a run from before there was a log. */
  steps: PersonJourneyStepDto[];
  /** What comes next, for someone still in it. */
  next: { step: string; at: string } | null;
}

export interface PersonJourneyStepDto {
  kind: StepEventDto['kind'];
  /** The step's name. */
  step: string | null;
  /** In words. */
  detail: string;
  at: string;
}

/** Something that happened to someone on the list; person-events.ts says it in words. */
export interface PersonEventDto {
  id: number;
  at: string;
  kind: 'joined' | 'removed' | 'edited' | 'tags' | 'opted_out' | 'opted_in';
  detail: Record<string, unknown>;
  /** The staff member who did it. */
  actor: string | null;
}

/** One email as it went out, with its links taken off. */
export interface SentEmailResponse {
  subject: string;
  /** Null for an email that was text only. */
  html: string | null;
  text: string | null;
  /** Resend no longer had it, so it was made again from the newsletter. */
  rebuilt: boolean;
}

/** Someone's profile, opened from the Subscribers table. */
export interface PersonProfileResponse {
  person: PersonDto;
  /** As Momence has them. */
  tags: string[];
  /** Added here by staff. */
  ownTags: string[];
  segments: { id: string; name: string }[];
  /** Newest first. */
  journeys: PersonJourneyDto[];
  /** Newest first, every one in the send log. */
  emails: PersonEmailDto[];
  /** Newest first. */
  history: PersonEventDto[];
  /** There is more history than this. */
  historyCut: boolean;
  /** Their page in Guests, for someone who can open it. */
  guestHref: string | null;
  /** They may have one all the same: ask Momence, through the guest route. */
  findGuest: boolean;
  /** Admins only, and only someone on the list: the others have nothing to edit. */
  canEdit: boolean;
}

export interface PersonGuestResponse {
  /** Null when Momence has nobody with that address. */
  href: string | null;
}

/** The columns the Subscribers table sorts by. */
export type PeopleSort =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'joined'
  | 'source'
  | 'lastContacted'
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
  /** Tag names in lower case: Momence's and our own. */
  tags: string[];
  /** Tags on the events there have been in Momence, in lower case. */
  eventTags: string[];
  /** Momence couldn't be asked for its tags, so only our own are there. */
  momenceFailed: boolean;
}

export interface OwnTagsResponse {
  /** Every tag of our own in use. */
  tags: string[];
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
  /** The campaigns in the Campaigns tool, for the picker and the link to this one's. */
  campaigns: { id: string; slug: string; name: string; archived: boolean }[];
}

export interface NewsletterPreviewResponse {
  subject: string;
  html: string;
  /** What stops this issue being sent; empty when it can go. */
  problems: string[];
}
