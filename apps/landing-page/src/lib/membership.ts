import { withBase } from './paths';
import type { MembershipContent } from './types';

// Unlimited membership facts, in one place. Tier features, /hi, partner pages,
// the /unlimited landing page and the homepage offer all build their wording
// from these, so a price or link change is one edit here.

const UNLIMITED = {
  price: 199,
  href: 'https://momence.com/m/1012456',
};

const membership: MembershipContent = {
  title: 'Membership',
  subtitle: `Interested in becoming a member? Join a community of people who are putting their health and connection first`,
  note: 'Memberships are not shareable.',
  tiers: [
    {
      id: 'unlimited',
      name: 'Unlimited',
      price: UNLIMITED.price,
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
        href: UNLIMITED.href,
        ariaLabel: `Join the Unlimited membership: $${UNLIMITED.price} per month`,
      },
    },
  ],
};

/** Wording shared by every page that pitches the Unlimited membership. */
export const unlimitedMembership = {
  unlimited: UNLIMITED,
  /** Monthly price: "$199/mo". */
  fromPrice: UNLIMITED.price,
  eyebrow: 'Unlimited Membership',
  /** The /unlimited landing page with every membership detail. The price is shown there, at checkout. */
  details: { label: "See everything that's included", href: withBase('/unlimited') },
  /** Primary call to action on promo surfaces: sends people to /unlimited rather than straight to checkout. */
  landing: { label: 'Explore Unlimited Membership', href: withBase('/unlimited') },
  /** Momence checkout, linked only from the /unlimited checkout step. */
  checkout: {
    label: 'Join Unlimited',
    href: UNLIMITED.href,
    ariaLabel: `Join the Unlimited membership: $${UNLIMITED.price} per month`,
  },
  /** One-line pitch, used on partner pages. */
  pitch: `Unlimited sauna + cold plunge for $${UNLIMITED.price}/mo, with 4 guest passes every month.`,
};

export default membership;
