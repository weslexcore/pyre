// Copy for the homepage offer section: how a first visit leads to membership,
// plus the intro and membership offers side by side. Neither card shows a price:
// each sends people to its landing page (/intro, /unlimited), which spells out
// the offer and shows the price at checkout. Steps and perks are shared with
// the /unlimited page (unlimited.ts) so the two never drift apart.
import { MEMBERSHIP_NAME, membershipIntro, membershipLanding } from './membership';
import type { OfferPhase, PhasedText } from './offer-phase';
import { introMembershipPerk, introOffer } from './sessions';
import unlimited from './unlimited';

const MEMBER_PERKS = [
  'Unlimited sauna + cold plunge',
  '4 guest passes every month',
  'Pause up to 3 months a year',
];

/** The membership card, in each phase of the founding offer. */
const membershipCard = (offer: OfferPhase, tagline: string) => ({
  offer,
  label: membershipIntro.eyebrow[offer],
  name: MEMBERSHIP_NAME[offer],
  tagline,
  perks: MEMBER_PERKS,
  cta: membershipLanding[offer],
});

const offer = {
  eyebrow: 'New here? Start here',
  heading: {
    founding: 'From first visit to founding member',
    standard: 'From first visit to member',
  } satisfies PhasedText,
  steps: unlimited.intro.steps,

  intro: {
    label: 'Intro',
    name: introOffer.headline,
    tagline: 'The full member experience, with no commitment.',
    perks: introOffer.perks,
    perk: introMembershipPerk,
    finePrint: 'Available once per customer.',
    cta: {
      label: introOffer.landing.label,
      href: introOffer.landing.href,
      ariaLabel: `See the intro offer: ${introOffer.pitch}`,
    },
  },

  memberships: [
    membershipCard('founding', 'Your monthly rate, locked in for life.'),
    membershipCard('standard', 'Make heat, cold and community part of your week.'),
  ],
};

export default offer;
