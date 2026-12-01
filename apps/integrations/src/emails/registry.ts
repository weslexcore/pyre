import type { ComponentType } from 'react';
import { ConfirmationEmail } from './components/ConfirmationEmail';
import { AdminMessage } from './templates/AdminMessage';
import { HoursChangeDecision } from './templates/HoursChangeDecision';
import { IncidentReported } from './templates/IncidentReported';
import { JourneyEmail } from './templates/JourneyEmail';
import { LostFoundClaimed } from './templates/LostFoundClaimed';
import { LostFoundFound } from './templates/LostFoundFound';
import { NewsletterEmail } from './templates/NewsletterEmail';
import { PartnerDenied } from './templates/PartnerDenied';
import { PartnerMemberConfirm } from './templates/PartnerMemberConfirm';
import { PartnerMemberVerified } from './templates/PartnerMemberVerified';
import { PartnerReconciliation } from './templates/PartnerReconciliation';
import { PartnerVerificationRequest } from './templates/PartnerVerificationRequest';
import { PartnerVerified } from './templates/PartnerVerified';
import { PyreAgentEmail } from './templates/PyreAgentEmail';
import { ReferralRedeemed } from './templates/ReferralRedeemed';
import { ReferralRewardEarned } from './templates/ReferralRewardEarned';
import { ScheduleLint } from './templates/ScheduleLint';
import { ShiftRequestDecision } from './templates/ShiftRequestDecision';
import { SubClaimedNotice } from './templates/SubClaimedNotice';
import { SubOpenNotice } from './templates/SubOpenNotice';
import { SubRequestNotice } from './templates/SubRequestNotice';
import { SubSwapAcceptedNotice } from './templates/SubSwapAcceptedNotice';
import { SubSwapOfferNotice } from './templates/SubSwapOfferNotice';
import { WeeklyShifts } from './templates/WeeklyShifts';
import type { EmailPropsByTemplate, EmailTemplateKey } from './types';

interface TemplateEntry<K extends EmailTemplateKey> {
  subject: (props: EmailPropsByTemplate[K]) => string;
  Component: ComponentType<EmailPropsByTemplate[K]>;
}

type Registry = { [K in EmailTemplateKey]: TemplateEntry<K> };

// Single source of truth: template key -> subject builder + component.
// Add a template here and to EmailPropsByTemplate (types.ts) to register a new email.
export const EMAIL_TEMPLATES: Registry = {
  confirmation: {
    // The date rides in the subject so the inbox row alone answers "when?".
    subject: (p) =>
      p.timeLabel
        ? `You're booked: ${p.sessionTitle} · ${p.dateLabel}`
        : `You're booked: ${p.sessionTitle}`,
    Component: ConfirmationEmail,
  },
  // Every dashboard-built journey email; the subject is written per step.
  journey: {
    subject: (p) => p.subject,
    Component: JourneyEmail,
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
  },
  'partner-verified': {
    subject: (p) => `You're verified - ${p.discountPercent}% off at Pyre`,
    Component: PartnerVerified,
  },
  'partner-denied': {
    subject: () => 'About your Pyre partner discount request',
    Component: PartnerDenied,
  },
  'partner-reconciliation': {
    subject: (p) => `Quarterly member check - Pyre x ${p.partnerName}`,
    Component: PartnerReconciliation,
  },
  'partner-member-confirm': {
    subject: (p) => `Confirm your ${p.partnerName} member perk`,
    Component: PartnerMemberConfirm,
  },
  'partner-member-verified': {
    subject: (p) => `Verified Pyre member: ${p.memberName} - Pyre x ${p.partnerName}`,
    Component: PartnerMemberVerified,
  },
  'referral-redeemed': {
    subject: (p) => `${p.referrerName} gave you ${p.discountPercent}% off at Pyre`,
    Component: ReferralRedeemed,
  },
  'referral-reward-earned': {
    subject: (p) => `${p.friendFirstName} booked - your Pyre reward is live`,
    Component: ReferralRewardEarned,
  },
  'admin-message': {
    subject: (p) => p.title,
    Component: AdminMessage,
  },
  // Written by Pyre Agent (send_email) for a staff member; the agent writes the subject.
  'pyre-agent-email': {
    subject: (p) => p.subject,
    Component: PyreAgentEmail,
  },
  'sub-request-notice': {
    subject: (p) =>
      `${p.emergency ? '[Emergency] ' : ''}${p.staffName} needs a sub: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubRequestNotice,
  },
  'sub-open-notice': {
    subject: (p) => `Can you cover ${p.shiftLabel} on ${p.dateLabel}?`,
    Component: SubOpenNotice,
  },
  'sub-claimed-notice': {
    subject: (p) => `${p.takerName} is covering ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubClaimedNotice,
  },
  'sub-swap-offer-notice': {
    subject: (p) => `${p.offererName} offered to swap shifts: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubSwapOfferNotice,
  },
  'sub-swap-accepted-notice': {
    subject: (p) =>
      `${p.offererName} and ${p.requesterName} swapped: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: SubSwapAcceptedNotice,
  },
  'weekly-shifts': {
    subject: (p) => `Your shifts this week — ${p.weekLabel}`,
    Component: WeeklyShifts,
  },
  'shift-request-decision': {
    subject: (p) =>
      p.decision === 'approved'
        ? `You're on: ${p.shiftLabel} on ${p.dateLabel}`
        : `Shift request update: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: ShiftRequestDecision,
  },
  'hours-change-decision': {
    subject: (p) =>
      p.decision === 'approved'
        ? `Hours updated: ${p.shiftLabel} on ${p.dateLabel}`
        : `Hours change update: ${p.shiftLabel} on ${p.dateLabel}`,
    Component: HoursChangeDecision,
  },
  'incident-reported': {
    subject: (p) =>
      `${p.severityLabel} incident: ${p.categoryLabel} in the ${p.areaLabel} (${p.reference})`,
    Component: IncidentReported,
  },
  'lost-found-found': {
    // A question, not an announcement — it has to read as worth opening from
    // the subject line alone, because most recipients of a session blast will
    // correctly decide it isn't theirs.
    subject: (p) => `Did you leave a ${p.itemLabel.toLowerCase()} at Pyre?`,
    Component: LostFoundFound,
  },
  'lost-found-claimed': {
    subject: (p) => `Claimed: ${p.itemLabel} (${p.reference})`,
    Component: LostFoundClaimed,
  },
  'schedule-lint': {
    // The counts are the whole story; zero parts are left out.
    subject: (p) =>
      `Schedule check: ${[
        p.cancelCount > 0 && `${p.cancelCount} to cancel`,
        p.fixCount > 0 && `${p.fixCount} to fix`,
        p.noticeCount > 0 && `${p.noticeCount} notice${p.noticeCount === 1 ? '' : 's'}`,
      ]
        .filter(Boolean)
        .join(', ')}`,
    Component: ScheduleLint,
  },
};

export type { EmailTemplateKey };
