import type { ComponentType } from 'react';
import { ConfirmationEmail, confirmationEditable } from './components/ConfirmationEmail';
import { customHtmlEmail } from './custom-html';
import type { EditableTemplate } from './editable';
import { plainEmail } from './plain';
import { pyreAgentEmailText, pyreAgentReplyText } from './pyre-agent-text';
import { AdminMessage } from './templates/AdminMessage';
import { HoursChangeDecision, hoursChangeDecisionEditable } from './templates/HoursChangeDecision';
import { IncidentReported, incidentReportedEditable } from './templates/IncidentReported';
import { JourneyEmail } from './templates/JourneyEmail';
import { LostFoundClaimed, lostFoundClaimedEditable } from './templates/LostFoundClaimed';
import { LostFoundFound, lostFoundFoundEditable } from './templates/LostFoundFound';
import { NewsletterEmail } from './templates/NewsletterEmail';
import { PartnerDenied, partnerDeniedEditable } from './templates/PartnerDenied';
import {
  PartnerMemberConfirm,
  partnerMemberConfirmEditable,
} from './templates/PartnerMemberConfirm';
import {
  PartnerMemberVerified,
  partnerMemberVerifiedEditable,
} from './templates/PartnerMemberVerified';
import {
  PartnerReconciliation,
  partnerReconciliationEditable,
} from './templates/PartnerReconciliation';
import {
  PartnerVerificationRequest,
  partnerVerificationRequestEditable,
} from './templates/PartnerVerificationRequest';
import { PartnerVerified, partnerVerifiedEditable } from './templates/PartnerVerified';
import { PyreAgentEmail } from './templates/PyreAgentEmail';
import { PyreAgentReply } from './templates/PyreAgentReply';
import { ReferralRedeemed, referralRedeemedEditable } from './templates/ReferralRedeemed';
import {
  ReferralRewardEarned,
  referralRewardEarnedEditable,
} from './templates/ReferralRewardEarned';
import { ScheduleLint, scheduleLintEditable, subjectSummaryOf } from './templates/ScheduleLint';
import {
  ShiftRequestDecision,
  shiftRequestDecisionEditable,
} from './templates/ShiftRequestDecision';
import { SubClaimedNotice, subClaimedNoticeEditable } from './templates/SubClaimedNotice';
import { SubOpenNotice, subOpenNoticeEditable } from './templates/SubOpenNotice';
import { SubRequestNotice, subRequestNoticeEditable } from './templates/SubRequestNotice';
import {
  SubSwapAcceptedNotice,
  subSwapAcceptedNoticeEditable,
} from './templates/SubSwapAcceptedNotice';
import { SubSwapOfferNotice, subSwapOfferNoticeEditable } from './templates/SubSwapOfferNotice';
import { TaskReminder } from './templates/TaskReminder';
import { WeeklyShifts, weeklyShiftsEditable } from './templates/WeeklyShifts';
import type { EmailPropsByTemplate, EmailTemplateKey } from './types';

interface TemplateEntry<K extends EmailTemplateKey> {
  subject: (props: EmailPropsByTemplate[K]) => string;
  Component: ComponentType<EmailPropsByTemplate[K]>;
  /**
   * Its words live in email_templates (lib/email/templates), edited on
   * /admin/email-templates: the fields and slots they are filled from. The
   * subject and Component above stay as the fallback when the row is missing
   * or broken, so a bad edit never stops the email.
   */
  editable?: EditableTemplate<K>;
  /**
   * The whole email as plain text, for a send that asked for no template:
   * when it returns words, they go out as the only part (no HTML, no layout).
   */
  plainText?: (props: EmailPropsByTemplate[K]) => string | null;
  /** The whole email, for a send whose author wrote its HTML: sent in place of the Component. */
  customHtml?: (props: EmailPropsByTemplate[K]) => { html: string; text: string } | null;
}

type Registry = { [K in EmailTemplateKey]: TemplateEntry<K> };

// Single source of truth: template key -> subject builder + component.
// Add a template here and to EmailPropsByTemplate (types.ts) to register a new email.
// To make its words editable on /admin/email-templates, give it `editable`,
// list it in lib/email/templates/catalog, and seed its row with a migration.
export const EMAIL_TEMPLATES: Registry = {
  confirmation: {
    // The date rides in the subject so the inbox row alone answers "when?".
    subject: (p) =>
      p.timeLabel
        ? `You're booked: ${p.sessionTitle} · ${p.dateLabel}`
        : `You're booked: ${p.sessionTitle}`,
    Component: ConfirmationEmail,
    editable: confirmationEditable,
  },
  // Every dashboard-built journey email; the subject is written per step.
  journey: {
    subject: (p) => p.subject,
    Component: JourneyEmail,
    plainText: (p) => (p.format === 'plain' ? plainEmail(p) : null),
    customHtml: (p) => (p.format === 'html' ? customHtmlEmail({ ...p, html: p.html ?? '' }) : null),
  },
  // The monthly newsletter. Registered so its live switch shows on
  // /admin/email-templates; the newsletter send job (lib/email/newsletter)
  // renders and sends it, never sendTemplate().
  newsletter: {
    subject: (p) => p.subject,
    Component: NewsletterEmail,
  },
  'partner-verification-request': {
    subject: (p) => `Membership check: ${p.customerName} - Pyre x ${p.partnerName}`,
    Component: PartnerVerificationRequest,
    editable: partnerVerificationRequestEditable,
  },
  'partner-verified': {
    subject: (p) => `You're verified - ${p.discountPercent}% off at Pyre`,
    Component: PartnerVerified,
    editable: partnerVerifiedEditable,
  },
  'partner-denied': {
    subject: () => 'About your Pyre partner discount request',
    Component: PartnerDenied,
    editable: partnerDeniedEditable,
  },
  'partner-reconciliation': {
    subject: (p) => `Quarterly member check - Pyre x ${p.partnerName}`,
    Component: PartnerReconciliation,
    editable: partnerReconciliationEditable,
  },
  'partner-member-confirm': {
    subject: (p) => `Confirm your ${p.partnerName} member perk`,
    Component: PartnerMemberConfirm,
    editable: partnerMemberConfirmEditable,
  },
  'partner-member-verified': {
    subject: (p) => `Verified Pyre member: ${p.memberName} - Pyre x ${p.partnerName}`,
    Component: PartnerMemberVerified,
    editable: partnerMemberVerifiedEditable,
  },
  'referral-redeemed': {
    subject: (p) => `${p.referrerName} gave you ${p.discountPercent}% off at Pyre`,
    Component: ReferralRedeemed,
    editable: referralRedeemedEditable,
  },
  'referral-reward-earned': {
    subject: (p) => `${p.friendFirstName} booked - your Pyre reward is live`,
    Component: ReferralRewardEarned,
    editable: referralRewardEarnedEditable,
  },
  'admin-message': {
    subject: (p) => p.title,
    Component: AdminMessage,
  },
  // Written by Pyre Agent (send_email) for a staff member; the agent writes the subject.
  'pyre-agent-email': {
    subject: (p) => p.subject,
    Component: PyreAgentEmail,
    plainText: pyreAgentEmailText,
  },
  // Pyre Agent's answer to an email sent to its own address; "Re: <their subject>".
  'pyre-agent-reply': {
    subject: (p) => p.subject,
    Component: PyreAgentReply,
    plainText: pyreAgentReplyText,
  },
  // A reminder set on a card came due (lib/boards/reminders); the card's title says what.
  'task-reminder': {
    subject: (p) => `Reminder: ${p.title}`,
    Component: TaskReminder,
  },
  'sub-request-notice': {
    subject: (p) =>
      `${p.emergency ? '[Emergency] ' : ''}${p.staffName} needs a sub: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubRequestNotice,
    editable: subRequestNoticeEditable,
  },
  'sub-open-notice': {
    subject: (p) => `Can you cover ${p.shiftLabel} on ${p.dateLabel}?`,
    Component: SubOpenNotice,
    editable: subOpenNoticeEditable,
  },
  'sub-claimed-notice': {
    subject: (p) => `${p.takerName} is covering ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubClaimedNotice,
    editable: subClaimedNoticeEditable,
  },
  'sub-swap-offer-notice': {
    subject: (p) => `${p.offererName} offered to swap shifts: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubSwapOfferNotice,
    editable: subSwapOfferNoticeEditable,
  },
  'sub-swap-accepted-notice': {
    subject: (p) =>
      `${p.offererName} and ${p.requesterName} swapped: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubSwapAcceptedNotice,
    editable: subSwapAcceptedNoticeEditable,
  },
  'weekly-shifts': {
    subject: (p) => `Your shifts this week — ${p.weekLabel}`,
    Component: WeeklyShifts,
    editable: weeklyShiftsEditable,
  },
  'shift-request-decision': {
    subject: (p) =>
      p.decision === 'approved'
        ? `You're on: ${p.shiftLabel} on ${p.dateLabel}`
        : `Shift request update: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: ShiftRequestDecision,
    editable: shiftRequestDecisionEditable,
  },
  'hours-change-decision': {
    subject: (p) =>
      p.decision === 'approved'
        ? `Hours updated: ${p.shiftLabel} on ${p.dateLabel}`
        : `Hours change update: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: HoursChangeDecision,
    editable: hoursChangeDecisionEditable,
  },
  'incident-reported': {
    subject: (p) =>
      `${p.severityLabel} incident: ${p.categoryLabel} in the ${p.areaLabel} (${p.reference})`,
    Component: IncidentReported,
    editable: incidentReportedEditable,
  },
  'lost-found-found': {
    // A question, not an announcement — it has to read as worth opening from
    // the subject line alone, because most recipients of a session blast will
    // correctly decide it isn't theirs.
    subject: (p) => `Did you leave a ${p.itemLabel.toLowerCase()} at Pyre?`,
    Component: LostFoundFound,
    editable: lostFoundFoundEditable,
  },
  'lost-found-claimed': {
    subject: (p) => `Claimed: ${p.itemLabel} (${p.reference})`,
    Component: LostFoundClaimed,
    editable: lostFoundClaimedEditable,
  },
  'schedule-lint': {
    // The counts are the whole story; zero parts are left out.
    subject: (p) => `Schedule check: ${subjectSummaryOf(p)}`,
    Component: ScheduleLint,
    editable: scheduleLintEditable,
  },
};

export type { EmailTemplateKey };
