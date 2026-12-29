// The founding membership ends on a date. At that moment, without a deploy, the
// site switches to the standard membership, the new credit prices (credits.ts,
// sessions.ts) and the new opening hours (location.ts). Pages are prerendered,
// so they carry both versions of whatever changes:
//
//   - Copy that differs is a `PhasedText` (built with `phased`), rendered with
//     components/OfferText.astro. List items and cards that belong to one phase
//     have an `offer`, rendered as `data-offer`.
//   - layouts/main.astro sets `data-offer-phase` on <html> before the first
//     paint, and styles/global.css hides whichever version is not on.
//   - Text that can only hold one version (page titles, JSON-LD, llms.txt) uses
//     `currentText` / `isCurrent`, which are settled when the site is built.
//
// Temporary: once the founding offer is over, keep the `standard` versions and delete
// this file. The type errors that leaves are the list of what to clean up.

/** `founding`: up to the switch, with the old prices and hours. `standard`: after it, with the new ones. */
export type OfferPhase = 'founding' | 'standard';

export const OFFER_PHASES: OfferPhase[] = ['founding', 'standard'];

/** End of the founding offer (exclusive): the end of January 6 in Richmond. */
export const FOUNDING_ENDS_AT = '2027-01-07T00:00:00-05:00';

export const offerAt = (time: number): OfferPhase =>
  time < Date.parse(FOUNDING_ENDS_AT) ? 'founding' : 'standard';

/** The phase when this was built, or when the server started for pages rendered on request. */
export const currentOffer: OfferPhase = offerAt(Date.now());

export type PhasedText = Record<OfferPhase, string>;

/** Copy that may or may not change when the founding offer ends. */
export type OfferCopy = string | PhasedText;

export const phased = (text: (offer: OfferPhase) => string): PhasedText => ({
  founding: text('founding'),
  standard: text('standard'),
});

export const currentText = (copy: OfferCopy): string =>
  typeof copy === 'string' ? copy : copy[currentOffer];

/** Whether an item is on now. One without an `offer` belongs to both phases. */
export const isCurrent = (item: { offer?: OfferPhase }): boolean =>
  !item.offer || item.offer === currentOffer;
