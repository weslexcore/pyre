import { withBase } from './paths';
import type { MembershipContent } from './types';

// Founding-membership facts, in one place. Tier features, the site banner,
// /hi, partner pages and the Rest Fest page all build their wording from
// these, so a price or deadline change is one edit here.

/** Last day the founding membership can be bought, for display. */
export const FOUNDING_DEADLINE = 'Jan 6';

/** End of the founding offer (exclusive), for anything that auto-expires. */
export const FOUNDING_ENDS_AT = '2027-01-07T00:00:00-05:00';

const UNLIMITED = {
  price: 199,
  /** Standard rate once the founding offer ends; shown struck through next to the founding price. */
  originalPrice: 219,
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
  /** Availability line: "Only available through Jan 6". */
  availability: `Only available through ${FOUNDING_DEADLINE}`,
  /** One-line pitch, used on partner pages. */
  pitch: `Unlimited access at $${UNLIMITED.price}/mo, locked in for life. The founding rate is only available through ${FOUNDING_DEADLINE}, then Unlimited goes to $${UNLIMITED.originalPrice}/mo.`,
  /** Announcement used by the site banner. No founding price: the banner links to /unlimited, which shows it at checkout. */
  announcement: 'Founding Unlimited Membership: your rate locked in for life.',
  /** Deadline sentence after the banner announcement; hidden on mobile, where the day countdown covers it. */
  announcementDeadline: `Join by ${FOUNDING_DEADLINE}, before it goes to $${UNLIMITED.originalPrice}/mo.`,
};

export default membership;
