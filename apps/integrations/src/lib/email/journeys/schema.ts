import { z } from 'zod';
import { EMAIL_HTML_MAX, htmlProblem } from '@/lib/email/custom-html';

// The journey definition: everything about a journey an admin can change from
// /admin/journeys, stored as one jsonb document on the journeys row and
// snapshotted into journey_revisions on every save. Plain zod and constants
// only, so the admin island and the server validate against the same schema.
//
// What a journey can DO is fixed by the catalogs below (conditions, triggers,
// actions, merge fields); what a journey IS — which of those it uses, when,
// and what the email says — is data. A journey that needs a new kind of
// condition is a code change here plus its implementation in ./catalog.

// --- Conditions ---

export const CONDITION_TYPES = [
  'has-active-membership',
  'has-active-intro',
  'intro-activated',
  'ever-bought-intro',
  'has-non-intro-purchase',
  'has-credits',
  'credits-expire-within',
  'intro-expired',
  'attended-trigger-session',
  'visited-since-enrollment',
  'has-tag',
  'total-visits-at-least',
] as const;

export type ConditionType = (typeof CONDITION_TYPES)[number];

export const conditionSchema = z.object({
  type: z.enum(CONDITION_TYPES),
  /** true flips the check: "has-credits" + negate = "has no credits". */
  negate: z.boolean().default(false),
  /** Only has-tag reads this. */
  tag: z.string().trim().max(80).optional(),
  /** total-visits-at-least: visits. credits-expire-within: days. */
  count: z.number().int().min(0).max(1000).optional(),
});

export type Condition = z.infer<typeof conditionSchema>;

export interface ConditionMeta {
  label: string;
  /** How the negated form reads, e.g. "Has no credits". */
  negatedLabel: string;
  description: string;
  param?: 'tag' | 'count';
  /** Needs the session that triggered enrollment (session-booked journeys). */
  needsSession?: boolean;
}

export const CONDITIONS: Record<ConditionType, ConditionMeta> = {
  'has-active-membership': {
    label: 'Has an active membership',
    negatedLabel: 'Has no active membership',
    description: 'A recurring subscription that is not the intro offer.',
  },
  'has-active-intro': {
    label: 'Has an active intro offer',
    negatedLabel: 'Has no active intro offer',
    description: 'The intro offer pack is on their account and not expired.',
  },
  'intro-activated': {
    label: 'Intro offer is activated',
    negatedLabel: 'Intro offer not activated yet',
    description:
      'They have booked with their intro offer, so its two weeks are running (Momence sets its start and end dates at the first booking).',
  },
  'ever-bought-intro': {
    label: 'Has ever bought the intro offer',
    negatedLabel: 'Has never bought the intro offer',
    description: 'Any intro offer purchase on record, expired or not.',
  },
  'has-non-intro-purchase': {
    label: 'Owns something beyond the intro',
    negatedLabel: 'Owns nothing beyond the intro',
    description: 'Any active membership or credit pack other than the intro offer.',
  },
  'has-credits': {
    label: 'Has credits left',
    negatedLabel: 'Has no credits left',
    description: 'Unused credits on any active pack (intro included).',
  },
  'credits-expire-within': {
    label: 'Has credits expiring within (days)',
    negatedLabel: 'Has no credits expiring within (days)',
    description: 'A pack with credits left that expires in this many days or fewer.',
    param: 'count',
  },
  'intro-expired': {
    label: 'Intro offer has expired',
    negatedLabel: 'Intro offer has not expired',
    description: 'They bought the intro offer and it is no longer active.',
  },
  'attended-trigger-session': {
    label: 'Checked in to the session',
    negatedLabel: 'Did not check in to the session',
    description: 'They were checked in to the session that enrolled them.',
    needsSession: true,
  },
  'visited-since-enrollment': {
    label: 'Visited since enrolling',
    negatedLabel: 'Has not visited since enrolling',
    description: 'Momence shows them in the studio after they entered this journey.',
  },
  'has-tag': {
    label: 'Has Momence tag',
    negatedLabel: 'Does not have Momence tag',
    description: 'A customer tag in Momence (exact name).',
    param: 'tag',
  },
  'total-visits-at-least': {
    label: 'Checked-in visits at least',
    negatedLabel: 'Checked-in visits fewer than',
    description: 'Lifetime checked-in visits.',
    param: 'count',
  },
};

// --- Triggers ---

export const TRIGGER_TYPES = [
  'session-booked',
  'purchased',
  'mailing-list-joined',
  'sweep',
  'manual',
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/** What a purchase trigger can be limited to (lib/purchases/classify kinds; renewals never enroll). */
export const PURCHASE_TRIGGER_KINDS = ['intro_offer', 'membership', 'credit_pack'] as const;
export type PurchaseTriggerKind = (typeof PURCHASE_TRIGGER_KINDS)[number];

export const PURCHASE_TRIGGER_KIND_LABELS: Record<PurchaseTriggerKind, string> = {
  intro_offer: 'Intro offer',
  membership: 'Membership',
  credit_pack: 'Credit pack',
};

/** The mailing lists a sign-up can join (lib/mailing-list/subscribe MAILING_LISTS). */
export const MAILING_LIST_TRIGGER_LISTS = ['newsletter', 'volunteer'] as const;
export type MailingListTriggerList = (typeof MAILING_LIST_TRIGGER_LISTS)[number];

export const MAILING_LIST_TRIGGER_LIST_LABELS: Record<MailingListTriggerList, string> = {
  newsletter: 'Newsletter',
  volunteer: 'Volunteer list',
};

/** The source of someone staff put on the list by hand (/admin/subscribers). */
export const ADDED_BY_STAFF = 'added_by_staff';

/** What the website forms send, and staff's own, offered as suggestions in the editor. */
export const SIGNUP_SOURCES = [
  'website_form',
  'promo_popup',
  'volunteer',
  'volunteer_empty_state',
  'hi',
  'referral',
  'bft',
  'embody',
  'humble-haven',
  ADDED_BY_STAFF,
] as const;

const SIGNUP_SOURCE_RE = /^[a-z0-9_-]{1,60}$/;
// An imported list: mailchimp-import, resend-import, import-2027, imported,
// csv-import-v2… Matched as a whole word, anywhere, so a partner slug that
// merely contains it (important-co) still enrolls.
const IMPORT_SOURCE_RE = /(^|[-_])import(ed)?([-_]|$)/;

/**
 * Whether joining the list this way can start a journey: through one of the
 * website's forms, or added by staff. Every Momence customer is added to the
 * newsletter (source momence), and old lists were imported (mailchimp,
 * *-import): neither is someone choosing to join, so neither ever starts one,
 * whatever the trigger lists.
 */
export function isSignupSource(source: string): boolean {
  const s = source.toLowerCase();
  return (
    SIGNUP_SOURCE_RE.test(s) &&
    s !== 'momence' &&
    !s.startsWith('mailchimp') &&
    !IMPORT_SOURCE_RE.test(s)
  );
}

export const triggerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session-booked'),
    /** Only a member's first-ever booking enrolls. */
    firstBookingOnly: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('purchased'),
    /** Only these kinds of purchase enroll; empty means any of them. */
    kinds: z.array(z.enum(PURCHASE_TRIGGER_KINDS)).default([]),
  }),
  z.object({
    type: z.literal('sweep'),
    /** Last seen in the studio at least this many days ago. */
    inactiveDays: z.number().int().min(1).max(3650).optional(),
    /** ...but no more than this many days ago (keeps long-lapsed customers out). */
    maxInactiveDays: z.number().int().min(1).max(3650).optional(),
    /** Lifetime checked-in visits at least this many. */
    minVisits: z.number().int().min(0).max(1000).optional(),
    /** Members carrying ALL of these tags. */
    withTags: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
    /** Members carrying NONE of these tags. */
    withoutTags: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
    /** Only members holding an active membership or credit pack. */
    withActivePurchase: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('mailing-list-joined'),
    /** The list they joined (a volunteer joins the newsletter too). */
    list: z.enum(MAILING_LIST_TRIGGER_LISTS).default('newsletter'),
    /** Only sign-ups from these sources enroll; empty means any of them. */
    sources: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(SIGNUP_SOURCE_RE, 'a source is lowercase letters, numbers, _ and -')
      )
      .max(20)
      .default([]),
  }),
  z.object({ type: z.literal('manual') }),
]);

export type Trigger = z.infer<typeof triggerSchema>;

export const TRIGGERS: Record<TriggerType, { label: string; description: string }> = {
  'session-booked': {
    label: 'Books a session',
    description:
      'Enrolls the moment Momence reports a booking. Steps can be timed from when the session ends.',
  },
  purchased: {
    label: 'Makes a purchase',
    description:
      'Enrolls the moment Momence reports a purchase: an intro offer, membership or credit pack. Renewals do not count.',
  },
  'mailing-list-joined': {
    label: 'Joins the mailing list',
    description:
      'Enrolls the moment someone signs up on the website, or staff add them on the Subscribers page, with an address new to the list. Most are not Momence customers yet: Momence conditions read as "no" for them, and tag actions wait until they are.',
  },
  sweep: {
    label: 'Matches an audience',
    description:
      'An hourly sweep of Momence members finds everyone who matches, e.g. not seen for 30 days.',
  },
  manual: {
    label: 'Added by hand',
    description: 'Only people you add from the People tab.',
  },
};

// --- Timing ---

export const TIMING_ANCHORS = ['trigger', 'previous', 'intro-expiry', 'credits-expiry'] as const;
export type TimingAnchor = (typeof TIMING_ANCHORS)[number];

export const timingSchema = z.object({
  anchor: z.enum(TIMING_ANCHORS),
  /** Hours from the anchor; negative = before it (only for the expiry anchors). */
  offsetHours: z
    .number()
    .min(-24 * 365)
    .max(24 * 365),
});

export type StepTiming = z.infer<typeof timingSchema>;

export const ANCHORS: Record<TimingAnchor, { label: string; description: string }> = {
  trigger: {
    label: 'Enrollment',
    description:
      'When they entered the journey. For session bookings, when the booked session ends.',
  },
  previous: {
    label: 'Previous email',
    description: 'When the previous step ran (or enrollment, for the first step).',
  },
  'intro-expiry': {
    label: 'Intro offer expiry',
    description:
      'When their intro offer pack expires. The step is skipped if they have no intro offer.',
  },
  'credits-expiry': {
    label: 'Credits expiry',
    description:
      'When their soonest-expiring credits run out (a pack with credits left). Skipped if none expire.',
  },
};

/** Anchors that can be counted backwards from ("2 days before ..."). */
export const EXPIRY_ANCHORS: readonly TimingAnchor[] = ['intro-expiry', 'credits-expiry'];

// --- Actions ---

export const actionSchema = z.object({
  type: z.enum(['add-tag', 'remove-tag']),
  tag: z.string().trim().min(1).max(80),
});

export type JourneyAction = z.infer<typeof actionSchema>;

// --- Email content ---

export const EMAIL_BACKGROUNDS = ['trees', 'clouds', 'lamps'] as const;
export type EmailBackgroundPreset = (typeof EMAIL_BACKGROUNDS)[number];

/** An image address an email can use: http(s), and nothing that could break out of CSS url(). */
export const EMAIL_IMAGE_URL_RE = /^https?:\/\/[^\s"'()<>{}\\]+$/;

export function isBackgroundPreset(value: string): value is EmailBackgroundPreset {
  return (EMAIL_BACKGROUNDS as readonly string[]).includes(value);
}

/** One of the Pyre photos, or the address of an uploaded one (/api/admin/email-media). */
export const emailBackgroundSchema = z.union([
  z.enum(EMAIL_BACKGROUNDS),
  z
    .string()
    .trim()
    .max(1000)
    .regex(EMAIL_IMAGE_URL_RE, 'A background must be one of the photos or an uploaded image'),
]);

/**
 * The logo at the top of the email: Pyre's, none, or the address of an
 * uploaded one. Journey and newsletter emails both offer the choice; unset
 * (every email saved before it existed) is Pyre's.
 */
export const emailLogoSchema = z.union([
  z.enum(['pyre', 'none']),
  z
    .string()
    .trim()
    .max(1000)
    .regex(EMAIL_IMAGE_URL_RE, "A logo must be Pyre's, none, or an uploaded image"),
]);

/** Button and divider colors — the Pyre brand palette (hex, since email clients need it). */
export const BUTTON_COLORS = {
  red: { label: 'Ember red', hex: '#d15232', text: '#f5f1e9' },
  sky: { label: 'Sky blue', hex: '#3991b7', text: '#f5f1e9' },
  gold: { label: 'Gold', hex: '#dbb155', text: '#23221c' },
  sage: { label: 'Sage', hex: '#839770', text: '#f5f1e9' },
  creme: { label: 'Creme', hex: '#f5f1e9', text: '#23221c' },
} as const;
export const BUTTON_COLOR_KEYS = ['red', 'sky', 'gold', 'sage', 'creme'] as const;
export type ButtonColor = (typeof BUTTON_COLOR_KEYS)[number];

export const BUTTON_STYLES = ['filled', 'outline', 'link'] as const;
export type ButtonStyle = (typeof BUTTON_STYLES)[number];
export const BUTTON_STYLE_LABELS: Record<ButtonStyle, string> = {
  filled: 'Solid button',
  outline: 'Outline button',
  link: 'Text link',
};

export const TEXT_ALIGNS = ['left', 'center', 'right', 'justify'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];
/** How a heading or text block lines up; unset is left. */
const textAlignSchema = z.enum(TEXT_ALIGNS).optional();

/** The blocks every email can use, the coded ones (lib/email/templates) included. */
export const basicBlockSchemas = [
  z.object({ type: z.literal('heading'), text: z.string().max(200), align: textAlignSchema }),
  /** Markdown (GFM): headings, lists, quotes, bold/italic, links, images. */
  z.object({ type: z.literal('paragraph'), text: z.string().max(20_000), align: textAlignSchema }),
  z.object({ type: z.literal('list'), items: z.array(z.string().max(500)).max(20) }),
  z.object({
    type: z.literal('button'),
    label: z.string().max(80),
    url: z.string().max(1000),
    /** Brand color (see BUTTON_COLORS). */
    color: z.enum(BUTTON_COLOR_KEYS).default('red'),
    /** filled = solid button, outline = bordered, link = underlined text. */
    style: z.enum(BUTTON_STYLES).default('filled'),
    /** Stretch across the email's width. */
    fullWidth: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('divider'),
    /** Brand color (see BUTTON_COLORS); unset is sky blue, as dividers always were. */
    color: z.enum(BUTTON_COLOR_KEYS).optional(),
  }),
  z.object({
    type: z.literal('image'),
    src: z.string().max(1000),
    alt: z.string().max(200),
    href: z.string().max(1000).optional(),
  }),
  // Retired: the editor no longer adds these, but saved emails still hold them.
  z.object({ type: z.literal('signoff'), text: z.string().max(200) }),
] as const;

/**
 * A Momence event's details as an email last saw them (lib/email/events). Kept
 * with the block so an email still reads right when Momence can't be reached,
 * and so every batch of one newsletter says the same thing.
 */
export const eventDetailsSchema = z.object({
  /** The event these are for; details left over from another event are ignored. */
  id: z.number().int().positive(),
  title: z.string().max(300),
  /** Plain text, as written in Momence. */
  description: z.string().max(10_000),
  /** ISO start time. */
  startsAt: z.string().max(40),
  /** As a guest reads them, in the bathhouse's time: "Saturday, January 10", "6:00 PM – 8:00 PM EST". */
  date: z.string().max(80),
  time: z.string().max(80),
  /**
   * An event booked in slots is several rows in Momence. These cover all of
   * its slots that day: "4:00 PM – 8:00 PM EST", "4 hours".
   */
  hours: z.string().max(300).optional(),
  duration: z.string().max(80).optional(),
  /** Found by tag: its other days, "Also Friday, January 9, 4:00 PM – 8:00 PM EST". */
  moreDates: z.string().max(1000).optional(),
  location: z.string().max(300),
  /** The event's page on pyresauna.com. */
  url: z.string().max(1000),
  imageUrl: z.string().max(1000).regex(EMAIL_IMAGE_URL_RE).optional(),
});

export type EventDetails = z.infer<typeof eventDetailsSchema>;

/** The most events one block can bring in by tag. */
export const MAX_TAGGED_EVENTS = 10;

/**
 * A Momence event, or the next few with a tag: for each, its picture, title, details and a button to its page. The
 * words hold {{eventTitle}} and the other event fields (EVENT_FIELDS in
 * ./merge-fields), so the block says whatever Momence says until someone
 * rewrites it.
 */
export const eventBlockSchema = z.object({
  type: z.literal('event'),
  /** The Momence event's id; null until one is picked (a template can leave it open). */
  eventId: z.number().int().positive().nullable().default(null),
  /**
   * Instead of one event, the next `limit` upcoming ones with any of these
   * Momence tags, looked up each time the email goes out. One that runs at
   * several times counts once, at its soonest. The block is left out
   * when there are none. Null for a block that features the event picked above.
   */
  tags: z.array(z.string().trim().min(1).max(100)).max(20).nullable().default(null),
  limit: z.number().int().min(1).max(MAX_TAGGED_EVENTS).default(3),
  /** Show the event's picture, when it has one. */
  image: z.boolean().default(true),
  /** Empty leaves the title out. */
  title: z.string().max(200).default('{{eventTitle}}'),
  /** Markdown. */
  text: z
    .string()
    .max(5000)
    .default('**{{eventDate}}**\n{{eventHours}}\n{{eventMoreDates}}\n\n{{eventDescription}}'),
  /** Empty leaves the button out. It opens the event's page. */
  buttonLabel: z.string().max(80).default('Book now'),
  buttonColor: z.enum(BUTTON_COLOR_KEYS).default('red'),
  /** Filled in by the server or the editor's picker, never written by hand. */
  event: eventDetailsSchema.optional(),
  /** The same for `tags`: the events found when the email was last looked at. */
  events: z.array(eventDetailsSchema).max(MAX_TAGGED_EVENTS).optional(),
});

export type EventBlock = z.infer<typeof eventBlockSchema>;

export const blockSchema = z.discriminatedUnion('type', [...basicBlockSchemas, eventBlockSchema]);

export type EmailBlock = z.infer<typeof blockSchema>;
/** A block before defaults are filled in (older saved buttons have no color/style). */
export type EmailBlockInput = z.input<typeof blockSchema>;
export type EmailBlockType = EmailBlock['type'];

export const blockContentSchema = z.object({
  type: z.literal('blocks'),
  /**
   * Unset is a designed email, drawn from its blocks. 'plain' sends their words
   * alone, as typed, with no layout and no HTML (lib/email/plain-text). 'html'
   * sends `html` instead of the blocks (lib/email/custom-html).
   */
  format: z.enum(['plain', 'html']).optional(),
  html: z
    .string()
    .max(EMAIL_HTML_MAX, 'The HTML is too long: inboxes cut off anything over about 100 KB.')
    .superRefine((html, ctx) => {
      const problem = htmlProblem(html);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    })
    .optional(),
  subject: z.string().trim().min(1, 'The email needs a subject line.').max(200),
  /** Inbox preview line. */
  preview: z.string().max(200).default(''),
  background: emailBackgroundSchema.default('trees'),
  /** Unset means Pyre's logo (see emailLogoSchema). */
  logo: emailLogoSchema.optional(),
  blocks: z.array(blockSchema).max(60),
});

export type BlockContent = z.infer<typeof blockContentSchema>;

/** No email: the step only waits and runs its actions (e.g. a discount window closing). */
export const noContentSchema = z.object({ type: z.literal('none') });

export const contentSchema = z.discriminatedUnion('type', [blockContentSchema, noContentSchema]);

export type StepContent = z.infer<typeof contentSchema>;

// --- Steps + journey ---

export const STEP_KEY_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export const stepSchema = z.object({
  /** Stable id — part of the send dedupe key; never changes once the step exists. */
  key: z.string().regex(STEP_KEY_RE, 'lowercase letters, numbers and dashes'),
  /** Admin-facing label, e.g. "Prorate offer". */
  name: z.string().trim().max(80).default(''),
  /** Archived steps are skipped but kept so send history keeps its meaning. */
  archived: z.boolean().default(false),
  timing: timingSchema,
  /**
   * Goes out the moment someone reaches this step (at enrollment, or right
   * after the step above), whatever its timing says: no hourly wait, no
   * 9am-8pm send window, no frequency cap.
   */
  sendImmediately: z.boolean().default(false),
  /** Skip this step (move on without sending) when ANY of these match. */
  skipIf: z.array(conditionSchema).max(10).default([]),
  /** Run just before the email is sent (e.g. tag them for a discount Price Rule). */
  actions: z.array(actionSchema).max(5).default([]),
  content: contentSchema,
});

export type JourneyStep = z.infer<typeof stepSchema>;

export const reentrySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('once') }),
  z.object({ mode: z.literal('cooldown'), days: z.number().int().min(1).max(3650) }),
]);

export type Reentry = z.infer<typeof reentrySchema>;

export const definitionSchema = z
  .object({
    description: z.string().max(1000).default(''),
    trigger: triggerSchema,
    /** Only enroll when ALL of these match at enrollment time. */
    enrollIf: z.array(conditionSchema).max(10).default([]),
    /** Leave the journey when ANY of these match (checked before every step). */
    exitIf: z.array(conditionSchema).max(10).default([]),
    reentry: reentrySchema.default({ mode: 'once' }),
    /** Run when someone finishes or leaves (e.g. remove the discount tag). */
    onEnd: z.array(actionSchema).max(5).default([]),
    /** Momence tag written after the final step (visible to staff). */
    completionTag: z.string().trim().max(80).optional(),
    /**
     * The Campaigns-tool campaign (its slug) this journey's links report into,
     * as utm_campaign. Absent: links use the journey id.
     */
    campaign: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'campaign must be a campaign slug')
      .max(120)
      .optional(),
    steps: z.array(stepSchema).max(30),
  })
  .superRefine((def, ctx) => {
    const seen = new Set<string>();
    def.steps.forEach((step, i) => {
      if (seen.has(step.key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', i, 'key'],
          message: `Duplicate step key "${step.key}"`,
        });
      }
      seen.add(step.key);
    });

    const needsSession = [...def.enrollIf, ...def.exitIf, ...def.steps.flatMap((s) => s.skipIf)]
      .filter((c) => CONDITIONS[c.type].needsSession)
      .map((c) => c.type);
    if (needsSession.length > 0 && def.trigger.type !== 'session-booked') {
      ctx.addIssue({
        code: 'custom',
        path: ['trigger'],
        message: `"${CONDITIONS[needsSession[0]].label}" only works for journeys triggered by a booking`,
      });
    }

    for (const c of [...def.enrollIf, ...def.exitIf, ...def.steps.flatMap((s) => s.skipIf)]) {
      const param = CONDITIONS[c.type].param;
      if (param === 'tag' && !c.tag) {
        ctx.addIssue({
          code: 'custom',
          path: ['conditions'],
          message: 'A tag condition needs a tag',
        });
      }
      if (param === 'count' && c.count == null) {
        ctx.addIssue({
          code: 'custom',
          path: ['conditions'],
          message: 'A visit-count condition needs a number',
        });
      }
    }
  });

export type JourneyDefinition = z.infer<typeof definitionSchema>;

export const JOURNEY_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** What the engine and the admin UI work with: the row plus its parsed definition. */
export interface JourneyRecord {
  id: string;
  name: string;
  enabled: boolean;
  /** Test mode: only whitelisted addresses enroll or receive. */
  testMode: boolean;
  archived: boolean;
  revision: number;
  updatedAt: string;
  updatedBy: string | null;
  definition: JourneyDefinition;
}

/** The utm_campaign every link in this journey's emails carries. */
export function journeyCampaign(
  journeyId: string,
  definition: Pick<JourneyDefinition, 'campaign'>
): string {
  return definition.campaign || journeyId;
}

export function describeCondition(c: Condition): string {
  const meta = CONDITIONS[c.type];
  const base = c.negate ? meta.negatedLabel : meta.label;
  if (meta.param === 'tag') return `${base} "${c.tag ?? ''}"`;
  if (meta.param === 'count') return `${base} ${c.count ?? ''}`;
  return base;
}

/** "4 hours after the session ends", "2 days before intro expiry". */
export function describeTiming(t: StepTiming, sessionTrigger = false): string {
  const abs = Math.abs(t.offsetHours);
  const amount =
    abs === 0
      ? ''
      : abs % 24 === 0
        ? `${abs / 24} ${abs / 24 === 1 ? 'day' : 'days'}`
        : `${abs} ${abs === 1 ? 'hour' : 'hours'}`;
  const anchor =
    t.anchor === 'trigger'
      ? sessionTrigger
        ? 'the session ends'
        : 'enrollment'
      : t.anchor === 'previous'
        ? 'the previous email'
        : t.anchor === 'intro-expiry'
          ? 'intro expiry'
          : 'their credits expire';
  if (!amount) {
    if (t.anchor === 'previous') return 'Right after the previous email';
    return t.anchor === 'trigger' && sessionTrigger ? 'When the session ends' : `At ${anchor}`;
  }
  return `${amount} ${t.offsetHours < 0 ? 'before' : 'after'} ${anchor}`;
}
