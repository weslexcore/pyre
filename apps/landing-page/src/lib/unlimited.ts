// Copy for the /unlimited landing page: sells the membership benefits first,
// and shows the price of the membership on sale only in the checkout step at
// the bottom of the page (`join`). Anyone not ready to commit is sent to the
// /intro landing page. Prices, links and the deadline come from membership.ts
// and sessions.ts so they stay in sync with the rest of the site.
import { CREDIT_PRICE_USD } from './credits';
import membership, { founding, membershipIntro, standard } from './membership';
import { type OfferCopy, type OfferPhase, type PhasedText, phased, ratesText } from './offer-phase';
import { introOffer } from './sessions';

const { price, originalPrice } = founding.unlimited;

const GUEST_PASSES = 4;
const INTRO_WEEKS = introOffer.days / 7;

export interface UnlimitedBenefit {
  /** Set on a benefit of only one phase of the founding offer. */
  offer?: OfferPhase;
  title: string;
  body: OfferCopy;
}

export interface UnlimitedFaq {
  offer?: OfferPhase;
  question: string;
  answer: string;
}

export interface UnlimitedStat {
  offer?: OfferPhase;
  value: string;
  label: string;
}

export interface UnlimitedStep {
  title: OfferCopy;
  body: OfferCopy;
}

/** The checkout card in each phase of the founding offer. */
export interface UnlimitedCheckout {
  offer: OfferPhase;
  price: number;
  originalPrice?: number;
  period: string;
  savings?: string;
  recap: string[];
  cta: { label: string; href: string; ariaLabel: string };
}

const RECAP = ['Unlimited sauna + cold plunge', `${GUEST_PASSES} guest passes every month`];

const unlimited = {
  meta: {
    title: {
      founding: 'Founding Unlimited Membership | Unlimited Sauna + Cold Plunge | Pyre Sauna',
      standard: 'Unlimited Membership | Unlimited Sauna + Cold Plunge | Pyre Sauna',
    } satisfies PhasedText,
    description: {
      founding: `Unlimited sauna + cold plunge in Richmond, VA, with your founding rate locked in for life. Only available through ${founding.deadline}. New here? Start with ${introOffer.pitch}.`,
      standard: `Unlimited sauna + cold plunge in Richmond, VA, with guest passes every month. New here? Start with ${introOffer.pitch}.`,
    } satisfies PhasedText,
  },

  hero: {
    eyebrow: membershipIntro.eyebrow,
    title: 'Unlimited sauna + cold plunge',
    subtitle: {
      founding:
        'Make heat, cold and community part of your week. Join as a founding member and your monthly rate is locked in for life.',
      standard:
        'Make heat, cold and community part of your week. Come as often as you like, and bring your people with you.',
    } satisfies PhasedText,
    /** Shown only while the founding offer is on. */
    pill: founding.availability,
    primaryCtas: [
      {
        offer: 'founding',
        label: 'Become a Founding Member',
        href: '#join',
        ariaLabel: 'Jump to the founding membership checkout',
      },
      {
        offer: 'standard',
        label: 'Become a Member',
        href: '#join',
        ariaLabel: 'Jump to the membership checkout',
      },
    ] satisfies { offer: OfferPhase; label: string; href: string; ariaLabel: string }[],
    secondaryCta: {
      label: `New here? Try ${INTRO_WEEKS} weeks unlimited`,
      href: introOffer.landing.href,
      ariaLabel: 'See the intro offer',
    },
  },

  /** Short proof points under the hero. */
  stats: [
    { value: `${GUEST_PASSES}`, label: 'guest passes every month' },
    { value: '15%', label: 'off merch, drinks + rentals' },
    {
      offer: 'founding',
      value: founding.deadline,
      label: 'last day to lock in the founding rate',
    },
    { offer: 'standard', value: '3', label: 'months of pause a year' },
  ] satisfies UnlimitedStat[],

  included: {
    heading: "What's included",
    subtitle: 'Everything you need to make Pyre a habit — and bring your people with you.',
    benefits: [
      {
        title: 'Unlimited sessions',
        body: 'Unlimited monthly credits for sauna + cold plunge. Come daily, come twice a day — book whenever there is room.',
      },
      {
        title: `${GUEST_PASSES} guest passes / month`,
        body: ratesText(
          (rates) =>
            `Bring a friend, partner or coworker on us, four times a month. That's up to $${GUEST_PASSES * CREDIT_PRICE_USD[rates]} of sessions to share.`
        ),
      },
      {
        title: '15% off the extras',
        body: 'Members save 15% on merch, drinks and private rentals.',
      },
      {
        title: 'Members-only community',
        body: 'Access to members-only events, members-only merch and the members WhatsApp group.',
      },
      {
        title: 'Pause when life happens',
        body: 'Traveling or need a break? Pause up to 3 months in any 12-month period.',
      },
      {
        offer: 'founding',
        title: 'Founding rate for life',
        body: `Your monthly rate never goes up, as long as you stay a member. Unlimited goes to $${originalPrice}/mo after ${founding.deadline}; founding members never pay it.`,
      },
    ] satisfies UnlimitedBenefit[],
  },

  /** The whole section is dropped once the founding offer ends. */
  founding: {
    heading: 'Why founding?',
    body: `Founding members are the people who help us build Pyre from day one. As a thank-you, your monthly rate is locked in for as long as you're a member, below the $${originalPrice}/mo standard rate. The founding rate is only available through ${founding.deadline}, and it won't come back.`,
    points: [
      'Your rate is locked in for life',
      'Never pay the standard Unlimited rate',
      'Pausing never changes your rate',
      `Only available through ${founding.deadline}`,
    ],
  },

  /**
   * Short "still not sure?" band after the checkout step that hands off to
   * the /intro landing page, which does the selling. `steps` are not rendered
   * here any more; the homepage offer section (offer.ts) still shares them.
   */
  intro: {
    eyebrow: 'Still not sure?',
    heading: `Start with ${INTRO_WEEKS} weeks unlimited`,
    body: `Try the full member experience for ${INTRO_WEEKS} weeks before you decide. Join during your intro and we'll take $${introOffer.membershipDiscount} off your first month.`,
    steps: [
      {
        title: 'Grab the intro',
        body: `${introOffer.days} days of unlimited sauna + cold plunge, plus a guest pass.`,
      },
      {
        title: 'Build the habit',
        body: 'Come as often as you like and bring a friend with your guest pass.',
      },
      {
        title: { founding: 'Join as a founding member', standard: 'Join as a member' },
        body: phased(
          (offer) =>
            `Upgrade before your intro ends and save $${introOffer.membershipDiscount} on month one.${offer === 'founding' ? ` Founding rate through ${founding.deadline}.` : ''}`
        ),
      },
    ] satisfies UnlimitedStep[],
    cta: {
      label: introOffer.landing.label,
      href: introOffer.landing.href,
      ariaLabel: `See the intro offer: ${introOffer.pitch}`,
    },
  },

  testimonials: {
    heading: 'From our community',
  },

  faqs: {
    heading: 'Membership questions',
    items: [
      {
        offer: 'founding',
        question: "What do you mean by 'for life'?",
        answer: `Your founding rate never goes up for as long as you keep your membership. Standard Unlimited costs more, and even if that price rises over the years, yours stays where it started. Pausing your membership doesn't affect your rate. If you cancel, the founding rate ends, and rejoining later would be at the standard rate.`,
      },
      {
        question: 'What counts as unlimited?',
        answer:
          'Unlimited monthly credits for sauna + cold plunge sessions. Book any session with open spots, as often as you like.',
      },
      {
        question: 'How do guest passes work?',
        answer: `You get ${GUEST_PASSES} guest passes every month. Add a friend when you book your session and they come with you on us.`,
      },
      {
        question: 'Can I pause my membership?',
        answer: 'Yes. You can pause for up to 3 months in any 12-month period.',
      },
      {
        question: 'Can I share my membership?',
        answer:
          'Memberships are for one person and are not shareable — but your guest passes are made for bringing people along.',
      },
      {
        question: "I've never been. Where should I start?",
        answer: `Start with the intro: ${introOffer.pitch}. Join as a member during your intro and take $${introOffer.membershipDiscount} off your first month.`,
      },
      {
        offer: 'founding',
        question: 'When does the founding rate end?',
        answer: `The founding rate is only available through ${founding.deadline}. After that, Unlimited goes to the standard rate of $${originalPrice}/mo.`,
      },
    ] satisfies UnlimitedFaq[],
  },

  /** Checkout step: the only place on the page that shows the price of the membership on sale. */
  join: {
    eyebrow: 'Ready to join?',
    heading: {
      founding: 'Lock in your founding rate',
      standard: 'Become a member',
    } satisfies PhasedText,
    body: {
      founding: `${founding.availability}. After that, Unlimited goes to $${originalPrice}/mo.`,
      standard: 'Come as often as you like.',
    } satisfies PhasedText,
    checkouts: [
      {
        offer: 'founding',
        price,
        originalPrice,
        period: '/mo for life',
        savings: `Save $${(originalPrice - price) * 12} a year vs. standard Unlimited`,
        recap: [...RECAP, 'Rate locked in for life'],
        cta: founding.checkout,
      },
      {
        offer: 'standard',
        price: standard.price,
        period: '/mo',
        recap: [...RECAP, '15% off merch, drinks + rentals'],
        cta: standard.checkout,
      },
    ] satisfies UnlimitedCheckout[] as UnlimitedCheckout[],
    finePrint: membership.note,
  },
};

export default unlimited;
