// Two dated changes happen on the site by themselves, without a deploy:
//
//   - At the start of January 6 the new credit prices (credits.ts, sessions.ts)
//     and opening hours (location.ts) begin: the `RatesPhase`.
//   - At the end of January 6 the founding membership gives way to the standard
//     one (membership.ts): the `OfferPhase`.
//
// Pages are prerendered, so they carry both versions of whatever changes:
//
//   - Copy that differs is a `PhasedText` or `RatesText`, rendered with
//     components/OfferText.astro. List items and cards that belong to one phase
//     have an `offer` or `rates`, rendered as `data-offer` or `data-rates`.
//   - layouts/main.astro sets `data-offer-phase` and `data-rates-phase` on
//     <html> before the first paint, and styles/global.css hides whichever
//     version is not on.
//   - Text that can only hold one version (page titles, JSON-LD, llms.txt) uses
//     `currentText` / `isCurrent`, which are settled when the site is built.
//
// Temporary: once both have passed, keep the `standard` and `new` versions and
// delete this file. The type errors that leaves are the list of what to clean up.

export type OfferPhase = 'founding' | 'standard';

export const OFFER_PHASES: OfferPhase[] = ['founding', 'standard'];

/** End of the founding offer (exclusive): the end of January 6 in Richmond. */
export const FOUNDING_ENDS_AT = '2027-01-07T00:00:00-05:00';

export const offerAt = (time: number): OfferPhase =>
  time < Date.parse(FOUNDING_ENDS_AT) ? 'founding' : 'standard';

/** The phase when this was built, or when the server started for pages rendered on request. */
export const currentOffer: OfferPhase = offerAt(Date.now());

/** Credit prices and opening hours: the ones until they change, and the ones after. */
export type RatesPhase = 'old' | 'new';

export const RATES_PHASES: RatesPhase[] = ['old', 'new'];

/** The new prices and hours apply from the start of Wednesday, January 6 in Richmond. */
export const NEW_RATES_AT = '2027-01-06T00:00:00-05:00';

export const ratesAt = (time: number): RatesPhase =>
  time < Date.parse(NEW_RATES_AT) ? 'old' : 'new';

/** The phase when this was built, or when the server started for pages rendered on request. */
export const currentRates: RatesPhase = ratesAt(Date.now());

export type PhasedText = Record<OfferPhase, string>;
export type RatesText = Record<RatesPhase, string>;

type CopyPart = string | PhasedText | RatesText;

/** Copy that may or may not change. A list is one run of text whose parts change separately. */
export type OfferCopy = CopyPart | CopyPart[];

export const phased = (text: (offer: OfferPhase) => string): PhasedText => ({
  founding: text('founding'),
  standard: text('standard'),
});

export const ratesText = (text: (rates: RatesPhase) => string): RatesText => ({
  old: text('old'),
  new: text('new'),
});

export const currentText = (copy: OfferCopy): string => {
  if (Array.isArray(copy)) return copy.map(currentText).join('');
  if (typeof copy === 'string') return copy;
  return 'founding' in copy ? copy[currentOffer] : copy[currentRates];
};

/** Whether an item is on now. One without an `offer` or `rates` always is. */
export const isCurrent = (item: { offer?: OfferPhase; rates?: RatesPhase }): boolean =>
  (!item.offer || item.offer === currentOffer) && (!item.rates || item.rates === currentRates);
