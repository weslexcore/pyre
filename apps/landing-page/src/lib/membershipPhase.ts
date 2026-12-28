// The founding → regular Unlimited switchover.
//
// Until FOUNDING_ENDS_AT the site sells the Founding Unlimited membership;
// from then on it sells the regular Unlimited membership. Wording that differs
// between the two is written as `phased(founding, regular)` and rendered with
// <Phased>, which outputs both and tags each with `data-phase`. Which one shows
// is decided by `data-membership` on <html>:
//
// - The server sets it from its own clock when the page is rendered (SSR pages
//   per request, prerendered pages at build time).
// - An inline script in the layout's <head> moves it to "regular" once the
//   visitor's clock passes FOUNDING_ENDS_AT, so prerendered or CDN-cached pages
//   switch on time too, and a page left open flips at midnight. It only ever
//   moves forward: a visitor whose clock runs slow still sees "regular" when
//   the server already rendered it.
//
// Once the switch has happened, remove the founding half of every `phased()`
// and this file (tracked in a GitHub issue).

/** End of the founding offer (exclusive): midnight Eastern at the end of Jan 6. */
export const FOUNDING_ENDS_AT = '2027-01-07T00:00:00-05:00';

const FOUNDING_ENDS_AT_MS = Date.parse(FOUNDING_ENDS_AT);

export type MembershipPhase = 'founding' | 'regular';

/** Which membership the site sells at `now` (server clock by default). */
export function membershipPhase(now: number = Date.now()): MembershipPhase {
  return now < FOUNDING_ENDS_AT_MS ? 'founding' : 'regular';
}

/** Wording that changes at the switchover. */
export interface PhasedText {
  founding: string;
  regular: string;
}

/** Either fixed wording or wording that changes at the switchover. */
export type Text = string | PhasedText;

export const phased = (founding: string, regular: string): PhasedText => ({ founding, regular });

/** Build phased wording from another piece of (maybe phased) wording. */
export function mapText(text: Text, fn: (value: string) => string): Text {
  return typeof text === 'string' ? fn(text) : phased(fn(text.founding), fn(text.regular));
}

/** The wording for one phase, for places that can't switch client-side (JSON-LD, meta tags, llms.txt). */
export function textAt(text: Text, phase: MembershipPhase = membershipPhase()): string {
  return typeof text === 'string' ? text : text[phase];
}

/**
 * Inline <head> script: switches <html data-membership> to "regular" once the
 * visitor's clock passes the cutoff, and again at the cutoff if the page is
 * still open then. Never switches back. Add `?membership=regular` to any URL
 * to preview the regular copy before the cutoff.
 */
export const membershipPhaseScript = `(function(){var end=${FOUNDING_ENDS_AT_MS};var root=document.documentElement;function apply(){if(Date.now()>=end||/[?&]membership=regular(&|$)/.test(location.search))root.setAttribute('data-membership','regular')}apply();var wait=end-Date.now();if(wait>0&&wait<2147483647)setTimeout(apply,wait+1000)})();`;
