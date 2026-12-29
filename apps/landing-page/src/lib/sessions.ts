import { CREDIT_PRICE_USD } from './credits';
import { MEMBERSHIP_NAME } from './membership';
import { OFFER_PHASES, type OfferPhase, phased } from './offer-phase';
import { withBase } from './paths';
import type { ActionRef } from './types';

/** A monthly subscription to the same number of credits as a pack, shown beside it. */
export interface SessionSubscription {
  name: string;
  price: number;
  originalPrice?: number;
  savings?: number;
  /** Billing period shown after the price: "/mo". */
  period: string;
  caption: string;
  href: string;
}

export interface SessionItem {
  id: string;
  /** Set when the item is only sold at these prices before, or after, they change (offer-phase.ts). */
  offer?: OfferPhase;
  name: string;
  price: number;
  originalPrice?: number;
  description: string;
  savings?: number;
  highlighted?: boolean;
  /** Fine print for the one-time option when a subscription is shown beside it. */
  caption?: string;
  /** When set, the row compares the one-time pack with this subscription. */
  subscription?: SessionSubscription;
  href?: string;
  /**
   * The row sells a landing page, not a checkout: the price is hidden and the
   * button opens `href` in the same tab. Used by the intro offer, whose price
   * is only shown on /intro at the checkout step.
   */
  landing?: boolean;
  /** Button label; defaults to "Buy". */
  ctaLabel?: string;
}

export interface SessionsContent {
  title: string;
  subtitle?: string;
  note?: string;
  items: SessionItem[];
  cta?: ActionRef;
}

/**
 * The intro offer, in one place. The credits section, partner pages, /hi and
 * the promo popup all build their wording from this object, so changing the
 * offer is one edit here.
 */
export const introOffer = {
  price: 50,
  /** Length of the unlimited intro period, in days. */
  days: 14,
  /** Dollars off the first month of membership when bought during the intro period. */
  membershipDiscount: 50,
  /** Headline form: "Intro // 2 Weeks Unlimited". */
  headline: '2 Weeks Unlimited',
  /** Shortest form, for tight spots like the promo tab. */
  shortLabel: '2 Weeks Unlimited',
  /** Sentence form, written to open a sentence: "Get 2 weeks of unlimited sauna + cold plunge for $50." */
  sentence: 'Get 2 weeks of unlimited sauna + cold plunge for $50',
  perks: ['Unlimited credits', '1 guest pass', '15% off drinks + merch'],
  /** Price-free pitch, written to open a sentence: "2 weeks of unlimited sauna + cold plunge". */
  pitch: '2 weeks of unlimited sauna + cold plunge',
  /** Momence checkout. Only the /intro checkout step links here; every other surface sends people to `landing`. */
  href: 'https://momence.com/m/966626',
  /** The /intro landing page that spells out the offer. The price is shown there, at checkout. */
  landing: { label: 'See the Intro Offer', href: withBase('/intro') },
};

/** Price caption: "for 2 weeks unlimited". */
export const introPriceNote = 'for 2 weeks unlimited';

/** Membership upsell line for the intro: "Join during your intro and take $50 off your first month." */
export const introMembershipPerk = phased(
  (offer) =>
    `Join the ${MEMBERSHIP_NAME[offer]} membership during your intro and take $${introOffer.membershipDiscount} off your first month.`
);

interface CreditPrices {
  pack2: number;
  pack4: number;
  subscription4: number;
  pack8: number;
  subscription8: number;
}

/** What packs and subscriptions cost, before and after the prices change. */
const CREDIT_PRICES: Record<OfferPhase, CreditPrices> = {
  founding: { pack2: 45, pack4: 85, subscription4: 75, pack8: 165, subscription8: 140 },
  standard: { pack2: 50, pack4: 95, subscription4: 85, pack8: 185, subscription8: 160 },
};

const PACK_CAPTION = 'Expires 3 months after purchase';
const SUBSCRIPTION_CAPTION = 'Billed monthly, credits expire monthly';

/** Credits, packs and subscriptions at the prices of one phase. */
function creditItems(offer: OfferPhase): SessionItem[] {
  const prices = CREDIT_PRICES[offer];
  /** A price plus its struck-through value and savings vs. buying single credits. */
  const creditPricing = (credits: number, price: number) => ({
    price,
    originalPrice: credits * CREDIT_PRICE_USD[offer],
    savings: credits * CREDIT_PRICE_USD[offer] - price,
  });

  return [
    {
      offer,
      id: 'single',
      name: '1 Credit',
      price: CREDIT_PRICE_USD[offer],
      description: 'Drop-in for an hour',
      href: '/events',
    },
    {
      offer,
      id: 'pack-2',
      name: '2 Credits',
      ...creditPricing(2, prices.pack2),
      description:
        'Come for a special event, stay for 2 hours, or come back again. Expires 3 months after purchase.',
      href: 'https://momence.com/m/702636',
    },
    {
      offer,
      id: 'pack-4',
      name: '4 Credits',
      ...creditPricing(4, prices.pack4),
      description: 'Build momentum - come back often or bring a friend.',
      caption: PACK_CAPTION,
      href: 'https://momence.com/m/630915',
      subscription: {
        name: 'Subscription',
        ...creditPricing(4, prices.subscription4),
        period: '/mo',
        caption: SUBSCRIPTION_CAPTION,
        href: 'https://momence.com/m/966625',
      },
    },
    {
      offer,
      id: 'pack-8',
      name: '8 Credits',
      ...creditPricing(8, prices.pack8),
      description: 'Our best value - designed for consistency and shared experiences.',
      caption: PACK_CAPTION,
      href: 'https://momence.com/m/630916',
      subscription: {
        name: 'Subscription',
        ...creditPricing(8, prices.subscription8),
        period: '/mo',
        caption: SUBSCRIPTION_CAPTION,
        href: 'https://momence.com/m/966622',
      },
    },
  ];
}

const sessions: SessionsContent = {
  title: 'Credits',
  note: 'All credits can be shared with friends & family!',
  items: [
    {
      id: 'intro',
      name: `Intro // ${introOffer.headline}`,
      price: introOffer.price,
      description: `New here? Unlimited sauna + cold plunge for 2 weeks, plus 1 guest pass and 15% off drinks + merch. Available once per customer.`,
      highlighted: true,
      href: introOffer.landing.href,
      landing: true,
      ctaLabel: 'Learn more',
    },
    ...OFFER_PHASES.flatMap(creditItems),
  ],
};

export default sessions;
