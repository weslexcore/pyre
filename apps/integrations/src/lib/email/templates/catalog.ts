// The coded emails whose words now live in the database (email_templates),
// edited on /admin/email-templates/<key> and suggested by Pyre Agent like a
// journey. For each: who it goes to, the fields its words can use (filled
// from each send's props by the template's own `editable.values`, next to
// its component in src/emails/templates), and the coded sections ("slots")
// it keeps — a booking card, a shift table — that the words sit around.
// Pure and client-bundle-safe: the editor, the API and the send all read it.
//
// Not here: journey and newsletter (their words are already blocks on their
// own pages), and pyre-agent-email, pyre-agent-reply and admin-message
// (written per send).

export const EDITABLE_TEMPLATE_KEYS = [
  'confirmation',
  'partner-verification-request',
  'partner-verified',
  'partner-denied',
  'partner-reconciliation',
  'partner-member-confirm',
  'partner-member-verified',
  'referral-redeemed',
  'referral-reward-earned',
  'lost-found-found',
  'lost-found-claimed',
  'sub-request-notice',
  'sub-open-notice',
  'sub-claimed-notice',
  'sub-swap-offer-notice',
  'sub-swap-accepted-notice',
  'weekly-shifts',
  'shift-request-decision',
  'hours-change-decision',
  'incident-reported',
  'schedule-lint',
] as const;

export type EditableTemplateKey = (typeof EDITABLE_TEMPLATE_KEYS)[number];

export function isEditableTemplateKey(value: unknown): value is EditableTemplateKey {
  return typeof value === 'string' && (EDITABLE_TEMPLATE_KEYS as readonly string[]).includes(value);
}

/**
 * Who reads it. Staff emails are operational (a sub request, a swap) — a bad
 * edit can change what one means — so only admins save them or approve a
 * suggested change to one.
 */
export type TemplateGroup = 'customers' | 'partners' | 'staff';

export const TEMPLATE_GROUP_LABELS: Record<TemplateGroup, string> = {
  customers: 'Customers',
  partners: 'Partner contacts',
  staff: 'Staff',
};

export interface TemplateField {
  label: string;
  /** For a yes/no field: what makes it set. Use it with {{#if}}. */
  flag?: boolean;
}

export interface TemplateSlot {
  label: string;
  description: string;
  /** The email doesn't work without it: it can be moved, not removed. */
  required: boolean;
}

export interface TemplateMeta {
  label: string;
  group: TemplateGroup;
  /** When it is sent, and to whom. */
  description: string;
  fields: Record<string, TemplateField>;
  slots?: Record<string, TemplateSlot>;
  /**
   * The background can be left to the email ("auto"): the confirmation picks
   * the photo for the session type.
   */
  autoBackground?: string;
  /** Shown above the editor: what the words must keep saying. */
  warning?: string;
}

const PRICE_RULE_WARNING =
  'This email states discount terms. They must match the Price Rule in Momence: if you change what the discount is or how it applies, change Momence first.';

const flag = (label: string): TemplateField => ({ label, flag: true });
const field = (label: string): TemplateField => ({ label });

const SHIFT_FIELDS = {
  shiftLabel: field('Shift name, e.g. Evening'),
  dateLabel: field('Shift date, e.g. Thursday, August 14'),
  timeLabel: field('Shift hours, e.g. 2:30p–8:30p'),
  scheduleUrl: field('Link to the schedule board'),
};

const SWAP_FIELDS = {
  ...SHIFT_FIELDS,
  offeredShiftLabel: field('The offered shift'),
  offeredDateLabel: field('The offered shift date'),
  offeredTimeLabel: field('The offered shift hours'),
};

export const TEMPLATE_CATALOG: Record<EditableTemplateKey, TemplateMeta> = {
  confirmation: {
    label: 'Booking confirmation',
    group: 'customers',
    description:
      'To a guest the moment Momence reports their booking. The heading and intro differ by session type (set in lib/email/confirmation-content.ts).',
    fields: {
      firstName: field('Guest first name'),
      sessionTitle: field('Session name'),
      dateLabel: field('Session date, e.g. Sat, June 20, 2026'),
      timeLabel: field('Session time; empty when the session could not be found'),
      arrivalLabel: field('When to arrive'),
      heading: field('Heading for the session type, e.g. "You\'re in!"'),
      intro: field('Intro paragraph for the session type'),
      venueAddress: field('Street address, one line'),
      sessionType: field('Session type, e.g. guided'),
    },
    slots: {
      'booking-details': {
        label: 'Booking details',
        description: 'When, where (with directions and parking) and add-to-calendar links.',
        required: true,
      },
      'session-image': {
        label: 'Session photo',
        description: "The event's own photo, else the session type's.",
        required: false,
      },
      faqs: {
        label: 'Questions and answers',
        description: 'The FAQs for the session type.',
        required: false,
      },
    },
    autoBackground: 'By session type (social sessions use the lamps photo)',
  },
  'partner-verification-request': {
    label: 'Partner membership check',
    group: 'partners',
    description:
      "To a partner's contacts when a customer asks for their member discount: one click confirms or denies them.",
    fields: {
      partnerName: field('Partner name'),
      customerName: field('Customer name'),
      customerEmail: field('Customer email'),
      customerPhone: field('Customer phone, when they gave one'),
      partnerMemberEmail: field('Email on their partner account, when different'),
      confirmUrl: field('Confirm link'),
      denyUrl: field('Deny link'),
      expiresDays: field('Days until the links expire'),
      otherRecipientCount: field('How many other partner contacts got it (0 when none)'),
      otherRecipientIsOne: flag('Set when exactly one other contact got it'),
    },
    warning: PRICE_RULE_WARNING,
  },
  'partner-verified': {
    label: 'Partner discount live',
    group: 'customers',
    description:
      'To the customer once the partner confirms them: the discount is on their account.',
    fields: {
      firstName: field('Customer first name'),
      partnerName: field('Partner name'),
      discountPercent: field('Discount percent, e.g. 15'),
      bookUrl: field('Link to book'),
    },
    warning: PRICE_RULE_WARNING,
  },
  'partner-denied': {
    label: 'Partner discount not confirmed',
    group: 'customers',
    description:
      "To the customer when the partner couldn't confirm them, or nobody answered before the links expired.",
    fields: {
      firstName: field('Customer first name'),
      partnerName: field('Partner name'),
      denied: flag('Set when the partner said no'),
      expired: flag('Set when nobody answered in time'),
    },
  },
  'partner-reconciliation': {
    label: 'Partner quarterly member check',
    group: 'partners',
    description: "Quarterly to a partner's contact: everyone holding their discount at Pyre.",
    fields: {
      partnerName: field('Partner name'),
      quarterLabel: field('Quarter, e.g. 2026-q3'),
      memberCount: field('How many members are listed'),
    },
    slots: {
      members: {
        label: 'Member list',
        description: 'Each member with the partner discount: name and email.',
        required: true,
      },
    },
    warning: PRICE_RULE_WARNING,
  },
  'partner-member-confirm': {
    label: 'Member perk: confirm',
    group: 'customers',
    description:
      'To a Pyre member who asked on /perks for us to vouch for them at a partner. Nothing is shared until they click.',
    fields: {
      partnerName: field('Partner name'),
      memberPerk: field('What the partner gives, e.g. 15% off'),
      confirmUrl: field('Confirm link'),
      expiresDays: field('Days until the link expires'),
    },
  },
  'partner-member-verified': {
    label: 'Member perk: verified member',
    group: 'partners',
    description:
      "To a partner's contacts once a member confirmed: Pyre vouches for their active membership.",
    fields: {
      partnerName: field('Partner name'),
      memberName: field('Member name (from Momence)'),
      memberEmail: field('Member email'),
      membershipName: field('Membership name'),
      memberSince: field('Membership start date; empty when unknown'),
      validThrough: field('Membership end date; empty when it renews'),
      memberPerk: field('What the partner gives, e.g. 15% off'),
      verifiedAt: field('Date Momence was checked'),
    },
  },
  'referral-redeemed': {
    label: 'Referral: friend welcome',
    group: 'customers',
    description: 'To the friend right after they redeem a referral code: their discount is live.',
    fields: {
      firstName: field('Friend first name'),
      referrerName: field('Who referred them'),
      discountPercent: field('Discount percent, e.g. 15'),
      bookUrl: field('Link to book'),
    },
    warning: PRICE_RULE_WARNING,
  },
  'referral-reward-earned': {
    label: 'Referral: reward earned',
    group: 'customers',
    description:
      'To the referrer when their friend books a first session: their thank-you is live.',
    fields: {
      firstName: field('Referrer first name'),
      friendFirstName: field('Friend first name'),
      bookUrl: field('Link to book'),
    },
    warning: PRICE_RULE_WARNING,
  },
  'lost-found-found': {
    label: 'Lost and found: is this yours?',
    group: 'customers',
    description:
      'To the person we think left an item, or to everyone in the session. Keep the item vague: the photo identifies it, and a detailed description tells a stranger what to say.',
    fields: {
      firstName: field('First name; empty when emailing a whole session'),
      reference: field('Case number, e.g. LF-2026-0007'),
      itemLabel: field('Item, e.g. Black water bottle'),
      itemLabelLower: field('Item in lowercase'),
      itemClause: field('"we found a black water bottle" (the log form previews this)'),
      itemClauseCapitalized: field('"We found a black water bottle"'),
      foundDateLabel: field('Date found'),
      donateDateLabel: field('Date it is donated'),
      donationPartner: field('Where unclaimed items go'),
      claimUrl: field('One-click claim link; empty when links are not set up'),
      photoUrl: field('Photo of the item; empty when there is none'),
    },
  },
  'lost-found-claimed': {
    label: 'Lost and found: claimed',
    group: 'staff',
    description: 'To staff the moment a guest clicks "this is mine", so the item is set aside.',
    fields: {
      reference: field('Case number'),
      itemLabel: field('Item'),
      itemLabelLower: field('Item in lowercase'),
      claimantLabel: field('Who claimed it'),
      claimantEmail: field('Their email'),
      sessionLabel: field('Session they were in; empty for a known owner'),
      itemUrl: field('Link to the item'),
    },
  },
  'sub-request-notice': {
    label: 'Sub requested (to admins)',
    group: 'staff',
    description: 'To every admin when someone asks for a sub for their shift.',
    fields: {
      staffName: field('Who asked'),
      ...SHIFT_FIELDS,
      notifiedCount: field('How many available people were emailed (0 when nobody)'),
      notifiedIsOne: flag('Set when exactly one person was emailed'),
      emergency: flag('Set when they marked it an emergency'),
      reason: field('Their reason, when they gave one'),
    },
  },
  'sub-open-notice': {
    label: 'Sub request (to available staff)',
    group: 'staff',
    description: 'To each person free that day, with a one-click link to take the shift.',
    fields: {
      firstName: field('Recipient first name'),
      requesterName: field('Who asked'),
      ...SHIFT_FIELDS,
      emergency: flag('Set when they marked it an emergency'),
      claimUrl: field('One-click claim link'),
    },
  },
  'sub-claimed-notice': {
    label: 'Sub found',
    group: 'staff',
    description: 'To every admin when someone takes a requested sub.',
    fields: {
      takerName: field('Who took it'),
      requesterName: field('Who asked'),
      ...SHIFT_FIELDS,
      untrainedDuties: field("Duties the taker isn't trained on; empty when none"),
    },
  },
  'sub-swap-offer-notice': {
    label: 'Swap offered',
    group: 'staff',
    description: 'To the person who asked for a sub when a teammate offers a swap instead.',
    fields: {
      firstName: field('Recipient first name'),
      offererName: field('Who offered'),
      ...SWAP_FIELDS,
      note: field('Their note, when they left one'),
    },
  },
  'sub-swap-accepted-notice': {
    label: 'Swap accepted',
    group: 'staff',
    description: 'To the admins and the offerer once a swap is accepted.',
    fields: {
      offererName: field('Who offered'),
      requesterName: field('Who asked'),
      ...SWAP_FIELDS,
      untrainedDuties: field("Duties the offerer isn't trained on; empty when none"),
      untrainedOfferedDuties: field("Duties the requester isn't trained on; empty when none"),
      anyUntrained: flag('Set when either of those has duties'),
    },
  },
  'weekly-shifts': {
    label: 'Your week (Monday shifts)',
    group: 'staff',
    description: 'Monday morning to each person with shifts or duties in the week ahead.',
    fields: {
      firstName: field('Recipient first name'),
      weekLabel: field('The week, e.g. Aug 17–23'),
      totalHours: field('Hours this week, e.g. 18.5'),
      shiftCount: field('Number of shifts (0 when only duties)'),
      shiftIsOne: flag('Set when exactly one shift'),
      dutyCount: field('Number of off-shift duties'),
      dutyIsOne: flag('Set when exactly one duty'),
      scheduleUrl: field('Link to the schedule board'),
      availabilityUrl: field('Link to the Availability tab'),
      confirmedRangeLabel: field('Dates the schedule is set for'),
      upcomingRangeLabel: field('Dates scheduled next'),
    },
    slots: {
      shifts: {
        label: 'Shifts and duties',
        description: 'Each shift (a link to it on the board), then off-shift duties.',
        required: true,
      },
      'time-off': {
        label: 'Time off',
        description: 'Their time off: the dates already set, then the weeks scheduled next.',
        required: true,
      },
    },
  },
  'shift-request-decision': {
    label: 'Shift request decided',
    group: 'staff',
    description: 'To the employee when a manager decides their request to work a shift.',
    fields: {
      firstName: field('Employee first name'),
      approved: flag('Set when approved'),
      ...SHIFT_FIELDS,
      reasonNote: field("The manager's note, when there is one"),
    },
  },
  'hours-change-decision': {
    label: 'Hours change decided',
    group: 'staff',
    description: 'To the employee when a manager decides their ask to change their hours.',
    fields: {
      firstName: field('Employee first name'),
      approved: flag('Set when approved'),
      ...SHIFT_FIELDS,
      fromTimeLabel: field('The hours they were on'),
      timeLabel: field('The hours they asked for'),
      reasonNote: field("The manager's note, when there is one"),
    },
  },
  'incident-reported': {
    label: 'Serious incident filed',
    group: 'staff',
    description:
      'To management the moment a severe or critical incident is filed, or one that called EMS or the police.',
    fields: {
      reference: field('Case number, e.g. INC-2026-0042'),
      severityLabel: field('Severity'),
      categoryLabel: field('Category'),
      areaLabel: field('Area'),
      occurredLabel: field('When it happened'),
      reportedByLabel: field('Who filed it'),
      immediateActions: field('What staff did'),
      incidentUrl: field('Link to the report'),
    },
    slots: {
      details: {
        label: 'Incident details',
        description: 'When, where, injuries and EMS, then the description as a quote.',
        required: true,
      },
    },
  },
  'schedule-lint': {
    label: 'Schedule check',
    group: 'staff',
    description: 'To the admins when the schedule check finds a new list of problems in Momence.',
    fields: {
      horizonLabel: field('Last day checked, e.g. Oct 12'),
      summary: field('"5 sessions to cancel, 2 to fix, 3 notices"'),
      subjectSummary: field('"5 to cancel, 2 to fix, 3 notices"'),
      cancelCount: field('Sessions to cancel'),
      fixCount: field('Sessions to fix'),
      noticeCount: field('Notices'),
      resolvedCount: field('Findings marked resolved and left out'),
      resolvedIsOne: flag('Set when exactly one is resolved'),
    },
    slots: {
      overlaps: {
        label: 'Special events on top of regular sessions',
        description: 'Each special event and the sessions under it, marked cancel or review.',
        required: true,
      },
      fixes: { label: 'Fix', description: 'Sessions with something to fix.', required: true },
      notices: { label: 'Notices', description: 'Everything else worth knowing.', required: true },
    },
  },
};

export function templateHref(key: string): string {
  return `/admin/email-templates/${encodeURIComponent(key)}`;
}

/** Whether this person may save (or approve a suggested change to) this template. */
export function canEditTemplate(access: { isAdmin: boolean }, key: EditableTemplateKey): boolean {
  return TEMPLATE_CATALOG[key].group !== 'staff' || access.isAdmin;
}
