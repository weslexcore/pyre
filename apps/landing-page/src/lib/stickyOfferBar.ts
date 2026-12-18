// Copy for the mobile sticky offer bar (components/StickyOfferBar.astro).
// Neither variant shows a price: both send people to a landing page (/intro,
// /unlimited) that spells out the offer and shows the price at checkout.
import { unlimitedMembership } from './membership';
import { introOffer } from './sessions';

const stickyOfferBar = {
  intro: {
    eyebrow: 'New here?',
    label: introOffer.headline,
    action: 'See offer',
    href: introOffer.landing.href,
    ariaLabel: `See the intro offer: ${introOffer.pitch}`,
  },
  membership: {
    eyebrow: unlimitedMembership.eyebrow,
    label: 'Unlimited sauna + cold plunge',
    action: 'Explore',
    href: unlimitedMembership.landing.href,
    ariaLabel: 'Explore the Unlimited membership',
  },
};

export default stickyOfferBar;
