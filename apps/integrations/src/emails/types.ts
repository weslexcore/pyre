// Per-template prop interfaces and the template -> props map that keeps the
// registry, sendTemplate(), and call sites type-safe.

import type { EmailBlockInput } from '@/lib/email/journeys/schema';

// Add-to-calendar URLs, built at send time (lib/calendar/links.ts). `ics` is
// the hosted signed .ics link ("Apple"); absent when no signing secret is set.
export interface CalendarLinks {
  google: string;
  outlook: string;
  ics?: string;
}

export interface ConfirmationEmailProps {
  firstName: string;
  sessionTitle: string;
  /** e.g. "Sat, June 20, 2026" */
  dateLabel: string;
  /** e.g. "10:00 AM – 12:00 PM EDT"; empty when the session couldn't be resolved. */
  timeLabel: string;
  /**
   * When to show up, as a clock time (lib/email/arrival.ts). Absent when the
   * session couldn't be resolved — the line simply doesn't render.
   */
  arrivalLabel?: string;
  /** Momence's event location; normalised to the venue address by the template. */
  location: string;
  // manageUrl: string;
  /** The booked event's own image; falls back to a stock header without it. */
  sessionImageUrl?: string;
  /** Canonical session type; selects the per-type copy in confirmation-content.ts. */
  sessionType: string;
  /** Absent when the session couldn't be resolved — the row simply doesn't render. */
  calendarLinks?: CalendarLinks;
}

export interface FaqItem {
  question: string;
  answer: string;
}

// Marketing templates all carry unsubscribeUrl — sendTemplate() injects it for
// kind: 'marketing' sends and EmailLayout renders it in the footer.
export interface MarketingEmailBaseProps {
  firstName: string;
  unsubscribeUrl?: string;
}

/** Dashboard-built journey email (/admin/journeys): blocks with merge fields already filled. */
export interface JourneyEmailProps extends MarketingEmailBaseProps {
  subject: string;
  preview: string;
  /** A preset photo (clouds, trees, lamps) or an uploaded image's address. */
  background: string;
  /** 'pyre' (or unset) for Pyre's logo, 'none' for no logo, or an uploaded image's address. */
  logo?: string;
  blocks: EmailBlockInput[];
  /** Event details held out of the blocks' Markdown (lib/email/events/fill). */
  fills?: readonly string[];
  /** utm_campaign for tracked links — the journey's campaign, else its id. */
  campaign: string;
  /** The step's key, prefixed onto each link's utm_content. */
  stepKey?: string;
  /** 'plain' (emails/plain.ts) and 'html' (emails/custom-html.ts) never go through this template. */
  format?: 'plain' | 'html';
  html?: string;
}

/**
 * The monthly newsletter (/admin/newsletters). Same blocks as a journey email;
 * unsubscribeUrl is required because the footer link is not optional here.
 */
export interface NewsletterEmailProps {
  subject: string;
  preview: string;
  /** A preset photo (clouds, trees, lamps) or an uploaded image's address. */
  background: string;
  /** 'pyre' (or unset) for Pyre's logo, 'none' for no logo, or an uploaded image's address. */
  logo?: string;
  blocks: EmailBlockInput[];
  /** Event details held out of the blocks' Markdown (lib/email/events/fill). */
  fills?: readonly string[];
  /** utm_campaign for tracked links: the newsletter campaign's slug. */
  campaign: string;
  unsubscribeUrl: string;
}

// Partner verification lifecycle (all transactional — no unsubscribeUrl).

export interface PartnerVerificationRequestProps {
  partnerName: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  partnerMemberEmail: string | null;
  confirmUrl: string;
  denyUrl: string;
  expiresDays: number;
  /**
   * How many OTHER partner contacts got their own copy. Recipients can't see
   * each other (one send per address), so the template says so explicitly.
   * Optional: 0 or absent renders nothing.
   */
  otherRecipientCount?: number;
}

export interface PartnerVerifiedProps {
  firstName: string;
  partnerName: string;
  discountPercent: number;
  bookUrl: string;
}

export interface PartnerDeniedProps {
  firstName: string;
  partnerName: string;
  /** 'denied' = partner said no; 'expired' = nobody responded in time. */
  reason: 'denied' | 'expired';
}

// Member perks (Pyre member -> partner; lib/partner/member-verification.ts).

export interface PartnerMemberConfirmProps {
  partnerName: string;
  /** What the partner gives Pyre members, e.g. "15% off". */
  memberPerk: string;
  confirmUrl: string;
  expiresDays: number;
}

export interface PartnerMemberVerifiedProps {
  partnerName: string;
  /** From Momence, not the form. */
  memberName: string;
  memberEmail: string;
  membershipName: string;
  /** ISO; the membership's start in Momence, when it has one. */
  memberSince: string | null;
  /** ISO; null = no end date (renews until cancelled). */
  validThrough: string | null;
  memberPerk: string;
  /** ISO; when Momence was checked. */
  verifiedAt: string;
}

export interface PartnerReconciliationProps {
  partnerName: string;
  /** e.g. "2026-q3" */
  quarterLabel: string;
  members: { name: string; email: string }[];
}

// Referral program lifecycle (both transactional — no unsubscribeUrl).

export interface ReferralRedeemedProps {
  firstName: string;
  /** The referrer as the friend knows them: "Wes" or "BFT Carytown". */
  referrerName: string;
  discountPercent: number;
  bookUrl: string;
}

export interface ReferralRewardEarnedProps {
  firstName: string;
  friendFirstName: string;
  bookUrl: string;
}

// Admin messages (/admin/messages) — transactional, to the message's audience.

export interface AdminMessageEmailProps {
  /** The admin who wrote it, as the roster names them. */
  authorName: string;
  title: string;
  /** The message body, markdown, with relative links already made absolute. */
  bodyMd: string;
  /** The message's thread on the dashboard. */
  messageUrl: string;
  /** The message asks the reader to confirm on the dashboard that they've read it. */
  requiresAck?: boolean;
}

// Pyre Agent email (send_email) — transactional, internal: only ever to
// people on the staff roster, on behalf of the person whose conversation or
// routine wrote it.

/** Pyre Agent's answer to an email a staff member sent its address. */
export interface PyreAgentReplyProps {
  /** "Re: <their subject>". */
  subject: string;
  /** The agent's answer, markdown, with relative links already made absolute. */
  bodyMd: string;
  /** What the answer proposed that is waiting to be applied, when anything is. */
  pendingNote?: string;
  /** Who on the team can read the whole conversation, when it is shared. */
  sharedNote?: string;
  /** The conversation on the dashboard's Pyre Agent page; left out for someone who cannot open it. */
  conversationUrl?: string;
}

export interface PyreAgentEmailProps {
  /** Who it is from, as the roster names them (the conversation's or routine's owner). */
  senderName: string;
  subject: string;
  /** The body, markdown, with relative links already made absolute. */
  bodyMd: string;
  /**
   * Send the body alone as a plain-text email: no branded layout, no HTML,
   * nothing added around the words. The body is then plain text, not markdown.
   */
  plain?: boolean;
  /** The saved routine that wrote it, when a routine run sent it. */
  routineTitle?: string;
  /** Who a reply goes to: the person it is from (the default), Pyre Agent, or both. */
  replyReaches?: 'sender' | 'agent' | 'both';
  /** The recipient was given the conversation too, and agentUrl opens it. */
  chatShared?: boolean;
  /** The dashboard's Pyre Agent page. */
  agentUrl: string;
}

// Task reminder — transactional, internal: a reminder set on a card came due
// and email was one of its channels (lib/boards/reminders).

export interface TaskReminderProps {
  /** The card's title: what to do. */
  title: string;
  boardName: string;
  /** When the reminder was set for, on the bathhouse's clock: "Tue, Dec 22, 9:00 AM". */
  whenLabel: string;
  /** Who set it, when that was somebody other than the recipient. */
  setByName?: string;
  /** The card's due date, formatted, when it has one. */
  dueLabel?: string;
  /** The start of the card's notes, plain text. */
  notesExcerpt?: string;
  /** The card on the dashboard. */
  cardUrl: string;
}

// Staff scheduling sub requests (all transactional — no unsubscribeUrl).

export interface SubRequestNoticeProps {
  staffName: string;
  shiftLabel: string;
  /** e.g. "Thursday, August 14" */
  dateLabel: string;
  /** e.g. "2:30p–8:30p" */
  timeLabel: string;
  /** How many available people were emailed a claim link. */
  notifiedCount: number;
  /** They marked it an emergency (can't work it). */
  emergency?: boolean;
  /** Their reason, if they gave one (admins only — never in the teammate email). */
  reason?: string | null;
  scheduleUrl: string;
}

export interface SubOpenNoticeProps {
  /** The recipient — the person who could take the shift. */
  firstName: string;
  requesterName: string;
  shiftLabel: string;
  dateLabel: string;
  timeLabel: string;
  /** They marked it an emergency. The reason itself is never sent to teammates. */
  emergency?: boolean;
  /** Signed one-click claim link bound to this recipient. */
  claimUrl: string;
  scheduleUrl: string;
}

export interface SubClaimedNoticeProps {
  takerName: string;
  requesterName: string;
  shiftLabel: string;
  dateLabel: string;
  timeLabel: string;
  scheduleUrl: string;
  /**
   * Duties the requester held that the taker isn't trained on — not carried
   * over, so somebody else on the shift needs them ("Plunge Care").
   */
  untrainedDuties?: string;
}

/** To the requester when a teammate offers to swap shifts instead of just taking theirs. */
export interface SubSwapOfferNoticeProps {
  /** The recipient — the person who asked for the sub. */
  firstName: string;
  offererName: string;
  /** The requested shift (the one the offerer would take). */
  shiftLabel: string;
  dateLabel: string;
  timeLabel: string;
  /** The offerer's shift (the one the requester would take). */
  offeredShiftLabel: string;
  offeredDateLabel: string;
  offeredTimeLabel: string;
  /** The offerer's message, if they left one. */
  note?: string | null;
  /** The board, where Accept / Decline live. */
  scheduleUrl: string;
}

/** To the admins and the offerer once a swap is accepted — both sides already moved. */
export interface SubSwapAcceptedNoticeProps {
  offererName: string;
  requesterName: string;
  /** The requested shift (now the offerer's). */
  shiftLabel: string;
  dateLabel: string;
  timeLabel: string;
  /** The offered shift (now the requester's). */
  offeredShiftLabel: string;
  offeredDateLabel: string;
  offeredTimeLabel: string;
  scheduleUrl: string;
  /** Duties on the requested shift the offerer isn't trained on — left unassigned. */
  untrainedDuties?: string;
  /** Duties on the offered shift the requester isn't trained on — left unassigned. */
  untrainedOfferedDuties?: string;
}

/** One shift on the Monday roundup, from the recipient's point of view. */
export interface WeeklyShiftItem {
  /** e.g. "Mon, Aug 17" */
  dayLabel: string;
  /** The shift window name: Morning / Evening / Maintenance... */
  shiftLabel: string;
  /** The recipient's own hours, e.g. "2:30p–8:30p" */
  timeLabel: string;
  /** Deep link straight to this shift on the board. */
  shiftUrl: string;
  /** The jobs they hold, e.g. "Setup · Host"; omitted when none are assigned. */
  dutiesLabel?: string;
  /** The shift's notes, if any (e.g. "Private event — 20 guests"). */
  notes?: string;
  /** A note for the recipient alone on this shift ("restock towels"). */
  personalNote?: string;
  /** True while the recipient has an open sub request on this shift. */
  subRequested?: boolean;
}

/** One off-shift duty on the Monday roundup ("Mon, Aug 17 — Fill Carboys"). */
export interface WeeklyDutyItem {
  /** e.g. "Mon, Aug 17" */
  dayLabel: string;
  /** "Fill Carboys" */
  dutyLabel: string;
  /** What it covers, from the duty list; omitted when there's nothing more to say. */
  detail?: string;
  /** Deep link to that day on the board. */
  dayUrl: string;
}

/** One time-off entry on the Monday roundup, as the person logged it. */
export interface WeeklyTimeOffItem {
  /** A trip: "Fri, Nov 20 – Sun, Nov 22" (one day: "Fri, Nov 20"); a weekly rule: "Every Tue/Thu". */
  whenLabel: string;
  /** "All day", or the hours they're out, e.g. "9a–12p". */
  timeLabel: string;
  /** Their own note on the entry, if any. */
  note?: string;
}

/**
 * The time off that falls in one stretch of the schedule — the window that's
 * already set, or the weeks about to be scheduled.
 */
export interface WeeklyTimeOffWindow {
  /** The dates the window covers, e.g. "Nov 9–22". */
  rangeLabel: string;
  /** Entries that touch the window, in the order they first apply; empty when none logged. */
  items: WeeklyTimeOffItem[];
}

export interface WeeklyShiftsProps {
  firstName: string;
  /** e.g. "Aug 17–23" */
  weekLabel: string;
  /**
   * Chronological. Empty only when they have off-shift duties and no shifts
   * (people with neither aren't emailed).
   */
  shifts: WeeklyShiftItem[];
  /** Off-shift duties they're down for this week, chronological; omitted when none. */
  offShiftDuties?: WeeklyDutyItem[];
  /** Total scheduled hours for the week, e.g. "18.5". */
  totalHours: string;
  scheduleUrl: string;
  /**
   * Their time off, split at the commitment horizon: the window the schedule
   * is set for (this week onward), then the two weeks after it, which get
   * scheduled next — the ask is to log any time off there now.
   */
  timeOff: {
    confirmed: WeeklyTimeOffWindow;
    upcoming: WeeklyTimeOffWindow;
  };
  /** The Availability tab, where they add time off. */
  availabilityUrl: string;
}

export interface HoursChangeDecisionProps {
  /** The requester — the employee whose hours change was decided. */
  firstName: string;
  decision: 'approved' | 'denied';
  shiftLabel: string;
  dateLabel: string;
  /** The hours they were on when they asked. */
  fromTimeLabel: string;
  /** The hours they asked for. */
  timeLabel: string;
  /** Optional reason the manager attached to the decision. */
  reasonNote?: string | null;
  scheduleUrl: string;
}

export interface ShiftRequestDecisionProps {
  /** The requester — the employee whose ask was decided. */
  firstName: string;
  decision: 'approved' | 'denied';
  shiftLabel: string;
  dateLabel: string;
  /** The hours the request covered. */
  timeLabel: string;
  /** Optional reason the manager attached to the decision. */
  reasonNote?: string | null;
  scheduleUrl: string;
}

// Sent to management when a serious incident is filed (severe/critical, or
// EMS/police involved). Everything here is already formatted for display —
// the template does no lookups of its own.
export interface IncidentReportedProps {
  /** Case number, e.g. "INC-2026-0042". */
  reference: string;
  severityLabel: string;
  categoryLabel: string;
  areaLabel: string;
  /** e.g. "Tuesday, August 21 at 7:42 PM" (bathhouse wall-clock time). */
  occurredLabel: string;
  /** Display name of whoever filed it, falling back to their email. */
  reportedByLabel: string;
  description: string;
  immediateActions: string;
  injuredCount: number;
  emsCalled: boolean;
  incidentUrl: string;
}

/**
 * "Did you leave something at Pyre?" — to the person we think owns an item, or
 * to everyone who was in session while it was left. The photo does the
 * identifying; the description stays vague on purpose, so the email is not a
 * recipe for claiming someone else's ring.
 */
export interface LostFoundFoundProps {
  /** Empty when we're asking a whole session and don't know who they are. */
  firstName: string;
  /** Case number, e.g. "LF-2026-0007". */
  reference: string;
  /** What it is, in the words a guest would recognise: "Black water bottle". */
  itemLabel: string;
  /** e.g. "Tuesday, September 2" (bathhouse wall-clock time). */
  foundDateLabel: string;
  /** The date it goes to the donation partner, e.g. "October 2". */
  donateDateLabel: string;
  /** Where unclaimed items go — "Furbish Thrift". */
  donationPartner: string;
  /** Signed one-click claim link. Absent when link signing isn't configured. */
  claimUrl?: string;
  /** A signed URL to the item's photo. Absent when there is no photo. */
  photoUrl?: string;
}

/** To staff, the moment a guest clicks "this is mine". */
export interface LostFoundClaimedProps {
  reference: string;
  itemLabel: string;
  /** Who claimed it — the person we emailed, not a typed-in name. */
  claimantLabel: string;
  claimantEmail: string;
  /** Which session put them on site, or "" for a known-owner send. */
  sessionLabel: string;
  itemUrl: string;
}

/** One session line on the schedule check. */
export interface ScheduleLintSession {
  title: string;
  /** e.g. "Thu, Sep 18 · 6:00 PM – 7:00 PM EDT" */
  whenLabel: string;
  /** "Open hours" / "Social" / "Guided" */
  typeLabel: string;
  /** "3 booked" / "No bookings" / "" when unknown */
  bookingLabel: string;
  /** The session's Momence page, when the feed carries one. */
  link?: string;
}

/** A regular session under a special event: cancel it, or just look at it. */
export interface ScheduleLintOverlapSession extends ScheduleLintSession {
  cancel: boolean;
}

/** A special event and everything overlapping it. */
export interface ScheduleLintOverlapGroup {
  eventTitle: string;
  whenLabel: string;
  location?: string;
  link?: string;
  /** Chronological; never empty. */
  sessions: ScheduleLintOverlapSession[];
}

/** Any other finding: what is wrong, and the session it is about (if one). */
export interface ScheduleLintLine {
  /** The rule that raised it, as named on /admin/schedule-lint. */
  rule: string;
  message: string;
  session?: ScheduleLintSession;
}

/**
 * To the admins whenever the schedule lint finds a list it has not reported
 * before: overlaps grouped by special event, then fixes, then notices. Every
 * change happens in Momence; the email only points there.
 */
export interface ScheduleLintProps {
  /** e.g. "Oct 12" — the last day scanned. */
  horizonLabel: string;
  cancelCount: number;
  fixCount: number;
  noticeCount: number;
  /**
   * Findings this run raised that an admin has marked resolved. Not listed —
   * only counted, so nobody has to wonder whether the email is the whole
   * picture. Manage them on /admin/schedule-lint.
   */
  resolvedCount: number;
  overlaps: ScheduleLintOverlapGroup[];
  fixes: ScheduleLintLine[];
  notices: ScheduleLintLine[];
}

export interface EmailPropsByTemplate {
  confirmation: ConfirmationEmailProps;
  journey: JourneyEmailProps;
  newsletter: NewsletterEmailProps;
  'partner-verification-request': PartnerVerificationRequestProps;
  'partner-verified': PartnerVerifiedProps;
  'partner-denied': PartnerDeniedProps;
  'partner-reconciliation': PartnerReconciliationProps;
  'partner-member-confirm': PartnerMemberConfirmProps;
  'partner-member-verified': PartnerMemberVerifiedProps;
  'referral-redeemed': ReferralRedeemedProps;
  'referral-reward-earned': ReferralRewardEarnedProps;
  'admin-message': AdminMessageEmailProps;
  'pyre-agent-email': PyreAgentEmailProps;
  'pyre-agent-reply': PyreAgentReplyProps;
  'task-reminder': TaskReminderProps;
  'sub-request-notice': SubRequestNoticeProps;
  'sub-open-notice': SubOpenNoticeProps;
  'sub-claimed-notice': SubClaimedNoticeProps;
  'sub-swap-offer-notice': SubSwapOfferNoticeProps;
  'sub-swap-accepted-notice': SubSwapAcceptedNoticeProps;
  'weekly-shifts': WeeklyShiftsProps;
  'shift-request-decision': ShiftRequestDecisionProps;
  'hours-change-decision': HoursChangeDecisionProps;
  'incident-reported': IncidentReportedProps;
  'lost-found-found': LostFoundFoundProps;
  'lost-found-claimed': LostFoundClaimedProps;
  'schedule-lint': ScheduleLintProps;
}

export type EmailTemplateKey = keyof EmailPropsByTemplate;
