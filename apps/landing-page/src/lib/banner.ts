import { unlimitedMembership } from './membership';

export interface BannerConfig {
  /** Unique ID used as the localStorage key. Change this to show a new announcement. */
  id: string;
  /** The announcement text displayed in the banner. */
  text: string;
  /** Optional text shown after `text` on wider screens only (hidden on mobile to save space). */
  desktopText?: string;
  /** Optional CTA link displayed alongside the text. */
  link?: {
    label: string;
    href: string;
    /** Opens in a new tab if true. Defaults to false. */
    external?: boolean;
  };
  /** Optional URL that makes the entire banner clickable. */
  href?: string;
  /** Whether the banner is currently active. Set to false to disable without removing code. */
  enabled: boolean;
  /** Optional ISO 8601 datetime string. Banner auto-hides client-side after this time. */
  expiresAt?: string;
}

const banner: BannerConfig = {
  id: 'unlimited-membership',
  text: 'Unlimited Membership: unlimited sauna + cold plunge.',
  desktopText: '4 guest passes every month.',
  // The /unlimited landing page, not the Momence checkout: the page spells out
  // the benefits and shows the price at its checkout step.
  href: unlimitedMembership.landing.href,
  // Off by default now that the founding offer has ended. Set to true to promote Unlimited.
  enabled: false,
};

export default banner;
