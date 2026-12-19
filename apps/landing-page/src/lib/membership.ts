import { FOUNDING_ENDS_AT, type MembershipPhase, membershipPhase } from './membershipPhase';
import { withBase } from './paths';
import type { MembershipContent } from './types';

// Membership facts, in one place. Tier features, the site banner, /hi,
// partner pages and the Rest Fest page all build their wording from these, so
// a price, link or deadline change is one edit here. The founding membership
// is sold until FOUNDING_ENDS_AT, the regular Unlimited membership after it
// (see membershipPhase.ts for how the site switches).

export { FOUNDING_ENDS_AT };

/** Last day the founding membership can be bought, for display. */
export const FOUNDING_DEADLINE = 'Dec 31';

const UNLIMITED = {
  price: 199,
  originalPrice: 249,
  href: 'https://momence.com/m/943595',
};

const membership: MembershipContent = {
  title: 'Membership',
  subtitle: `Interested in becoming a member? Join a community of people who are putting their health and connection first`,
  note: 'Founding rates are locked in for life. Memberships are not shareable.',
  tiers: [
    {
      id: 'unlimited',
      name: 'Founding Unlimited',
      price: UNLIMITED.price,
      originalPrice: UNLIMITED.originalPrice,
      period: '/month for life',
      description:
        'Unlimited access, locked at the founding rate for life. The deepest way to make Pyre part of your routine.',
      popular: true,
      features: [
        { text: 'Unlimited monthly credits', highlighted: true },
        { text: '4 guest passes per month' },
        { text: '15% off merch + drinks + private rentals' },
        { text: 'Access to members-only events + merch + members-only WhatsApp group' },
        { text: 'Pause up to 3 months in any 12-month period' },
        { text: `Only available through ${FOUNDING_DEADLINE}`, highlighted: true },
      ],
      cta: {
        label: 'Claim Founding Membership',
        href: UNLIMITED.href,
        ariaLabel: `Claim Founding Unlimited membership — $${UNLIMITED.price} per month for life`,
      },
    },
  ],
};

/** Wording shared by every page that pitches the founding membership. */
export const founding = {
  deadline: FOUNDING_DEADLINE,
  endsAt: FOUNDING_ENDS_AT,
  unlimited: UNLIMITED,
  /** Monthly price: "$199/mo". */
  fromPrice: UNLIMITED.price,
  eyebrow: 'Founding Membership',
  /** The /unlimited landing page with every membership detail. The price is shown there, at checkout. */
  details: { label: "See everything that's included", href: withBase('/unlimited') },
  /** Primary call to action on promo surfaces: sends people to /unlimited rather than straight to checkout. */
  landing: { label: 'Explore Founding Membership', href: withBase('/unlimited') },
  /** Momence checkout, linked only from the /unlimited checkout step. */
  checkout: {
    label: 'Claim Founding Membership',
    href: UNLIMITED.href,
    ariaLabel: `Claim the Founding Unlimited membership: $${UNLIMITED.price} per month for life`,
  },
  /** Availability line: "Only available through Dec 31". */
  availability: `Only available through ${FOUNDING_DEADLINE}`,
  /** One-line pitch, used on partner pages. */
  pitch: `Unlimited access at $${UNLIMITED.price}/mo, locked in for life. The founding rate is only available through ${FOUNDING_DEADLINE}.`,
  /** Announcement used by the site banner. No price: the banner links to /unlimited, which shows it at checkout. */
  announcement: 'Founding Unlimited Membership: your rate locked in for life.',
  /** Deadline sentence after the banner announcement; hidden on mobile, where the day countdown covers it. */
  announcementDeadline: `Only available through ${FOUNDING_DEADLINE}.`,
};

/** Regular Unlimited: sold from FOUNDING_ENDS_AT on. */
const REGULAR_UNLIMITED = {
  price: 199,
  href: 'https://momence.com/m/1012456',
};

/** Membership section content once the founding offer has ended. */
export const regularMembership: MembershipContent = {
  title: membership.title,
  subtitle: membership.subtitle,
  note: 'Memberships are not shareable.',
  tiers: [
    {
      id: 'unlimited',
      name: 'Unlimited',
      price: REGULAR_UNLIMITED.price,
      period: '/month',
      description:
        'Unlimited sauna + cold plunge. The deepest way to make Pyre part of your routine.',
      popular: true,
      features: [
        { text: 'Unlimited monthly credits', highlighted: true },
        { text: '4 guest passes per month' },
        { text: '15% off merch + drinks + private rentals' },
        { text: 'Access to members-only events + merch + members-only WhatsApp group' },
        { text: 'Pause up to 3 months in any 12-month period' },
      ],
      cta: {
        label: 'Join Unlimited',
        href: REGULAR_UNLIMITED.href,
        ariaLabel: `Join the Unlimited membership: $${REGULAR_UNLIMITED.price} per month`,
      },
    },
  ],
};

/** Wording shared by every page that pitches the regular Unlimited membership. */
export const unlimitedMembership = {
  unlimited: REGULAR_UNLIMITED,
  /** Monthly price: "$199/mo". */
  fromPrice: REGULAR_UNLIMITED.price,
  eyebrow: 'Unlimited Membership',
  /** The /unlimited landing page with every membership detail. The price is shown there, at checkout. */
  details: { label: "See everything that's included", href: withBase('/unlimited') },
  /** Primary call to action on promo surfaces: sends people to /unlimited rather than straight to checkout. */
  landing: { label: 'Explore Unlimited Membership', href: withBase('/unlimited') },
  /** Momence checkout, linked only from the /unlimited checkout step. */
  checkout: {
    label: 'Join Unlimited',
    href: REGULAR_UNLIMITED.href,
    ariaLabel: `Join the Unlimited membership: $${REGULAR_UNLIMITED.price} per month`,
  },
  /** One-line pitch, used on partner pages. */
  pitch: `Unlimited sauna + cold plunge for $${REGULAR_UNLIMITED.price}/mo, with 4 guest passes every month.`,
};

/**
 * The membership tiers for a phase: founding until FOUNDING_ENDS_AT, regular after.
 * Use it where the page can't switch in the browser (JSON-LD, llms.txt).
 */
export function membershipAt(phase: MembershipPhase = membershipPhase()): MembershipContent {
  return phase === 'regular' ? regularMembership : membership;
}

export default membership;
