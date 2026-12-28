import { FOUNDING_ENDS_AT, type OfferPhase, type PhasedText } from './offer-phase';
import { withBase } from './paths';
import type { MembershipContent, MembershipFeature } from './types';

// Membership facts, in one place. Tier features, the site banner, /hi and
// partner pages all build their wording from these, so a price or deadline
// change is one edit here (the moment the offer ends is in offer-phase.ts).

/** Last day the founding membership can be bought, for display. */
export const FOUNDING_DEADLINE = 'Jan 6';

const UNLIMITED = {
  price: 199,
  /** Standard rate once the founding offer ends; shown struck through next to the founding price. */
  originalPrice: 219,
  href: 'https://momence.com/m/943595',
};

/**
 * Momence checkout for the standard membership. It is the founding product's
 * link, so that product has to charge the standard rate once the offer ends;
 * if standard Unlimited gets a product of its own, put its link here.
 */
const STANDARD_HREF = UNLIMITED.href;

const FEATURES: MembershipFeature[] = [
  { text: 'Unlimited monthly credits', highlighted: true },
  { text: '4 guest passes per month' },
  { text: '15% off merch + drinks + private rentals' },
  { text: 'Access to members-only events + merch + members-only WhatsApp group' },
  { text: 'Pause up to 3 months in any 12-month period' },
];

const membership: MembershipContent = {
  title: 'Membership',
  subtitle: `Interested in becoming a member? Join a community of people who are putting their health and connection first`,
  note: {
    founding: 'Founding rates are locked in for life. Memberships are not shareable.',
    standard: 'Memberships are not shareable.',
  },
  // One tier per phase of the offer: only one of them is on show at a time.
  tiers: [
    {
      id: 'unlimited',
      offer: 'founding',
      name: 'Founding Unlimited',
      price: UNLIMITED.price,
      originalPrice: UNLIMITED.originalPrice,
      period: '/month for life',
      description:
        'Unlimited access, locked at the founding rate for life. The deepest way to make Pyre part of your routine.',
      popular: true,
      features: [
        ...FEATURES,
        {
          text: `Only available through ${FOUNDING_DEADLINE}, then $${UNLIMITED.originalPrice}/mo`,
          highlighted: true,
        },
      ],
      cta: {
        label: 'Claim Founding Membership',
        href: UNLIMITED.href,
        ariaLabel: `Claim Founding Unlimited membership — $${UNLIMITED.price} per month for life`,
      },
    },
    {
      id: 'unlimited-standard',
      offer: 'standard',
      name: 'Unlimited',
      price: UNLIMITED.originalPrice,
      period: '/month',
      description: 'Unlimited access. The deepest way to make Pyre part of your routine.',
      popular: true,
      features: FEATURES,
      cta: {
        label: 'Join Unlimited',
        href: STANDARD_HREF,
        ariaLabel: `Join Unlimited membership — $${UNLIMITED.originalPrice} per month`,
      },
    },
  ],
};

/** Wording shared by every page that pitches the founding membership. */
export const founding = {
  deadline: FOUNDING_DEADLINE,
  endsAt: FOUNDING_ENDS_AT,
  unlimited: UNLIMITED,
  /** Primary call to action on promo surfaces: sends people to /unlimited rather than straight to checkout. */
  landing: { label: 'Explore Founding Membership', href: withBase('/unlimited') },
  /** Momence checkout, linked only from the /unlimited checkout step. */
  checkout: {
    label: 'Claim Founding Membership',
    href: UNLIMITED.href,
    ariaLabel: `Claim the Founding Unlimited membership: $${UNLIMITED.price} per month for life`,
  },
  /** Availability line: "Only available through Jan 6". */
  availability: `Only available through ${FOUNDING_DEADLINE}`,
  /** Announcement used by the site banner. No founding price: the banner links to /unlimited, which shows it at checkout. */
  announcement: 'Founding Unlimited Membership: your rate locked in for life.',
  /** Deadline sentence after the banner announcement; hidden on mobile, where the day countdown covers it. */
  announcementDeadline: `Join by ${FOUNDING_DEADLINE}, before it goes to $${UNLIMITED.originalPrice}/mo.`,
};

/** The standard membership, sold once the founding offer ends. */
export const standard = {
  price: UNLIMITED.originalPrice,
  landing: { label: 'Explore Membership', href: withBase('/unlimited') },
  checkout: {
    label: 'Join Unlimited',
    href: STANDARD_HREF,
    ariaLabel: `Join the Unlimited membership: $${UNLIMITED.originalPrice} per month`,
  },
};

/** Membership name, for use in a sentence. */
export const MEMBERSHIP_NAME: PhasedText = {
  founding: 'Founding Unlimited',
  standard: 'Unlimited',
};

/** Call to action on cards that lead to /unlimited. */
export const membershipLanding: Record<
  OfferPhase,
  { label: string; href: string; ariaLabel: string }
> = {
  founding: {
    ...founding.landing,
    ariaLabel: 'Explore the Founding Unlimited membership and everything it includes',
  },
  standard: {
    ...standard.landing,
    ariaLabel: 'Explore the Unlimited membership and everything it includes',
  },
};

/** Heading and one-line pitch over the membership cards on partner pages. */
export const membershipIntro: { eyebrow: PhasedText; pitch: PhasedText } = {
  eyebrow: { founding: 'Founding Membership', standard: 'Membership' },
  pitch: {
    founding: `Unlimited access at $${UNLIMITED.price}/mo, locked in for life. The founding rate is only available through ${FOUNDING_DEADLINE}, then Unlimited goes to $${UNLIMITED.originalPrice}/mo.`,
    standard: `Unlimited access at $${UNLIMITED.originalPrice}/mo.`,
  },
};

/** The /unlimited landing page with every membership detail. The price is shown there, at checkout. */
export const membershipDetails = {
  label: "See everything that's included",
  href: withBase('/unlimited'),
};

/** "Do you offer membership?" on the events page; `membershipDetails` follows it. */
export const membershipAnswer: PhasedText = {
  founding: `Yes. Founding Unlimited locks in your monthly rate for life: unlimited sessions, 4 guest passes a month and 15% off merch, drinks and private rentals. ${founding.availability}.`,
  standard:
    'Yes. Unlimited gets you unlimited sessions, 4 guest passes a month and 15% off merch, drinks and private rentals.',
};

export default membership;
