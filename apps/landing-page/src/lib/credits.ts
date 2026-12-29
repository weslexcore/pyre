import { type OfferPhase, offerAt } from './offer-phase';

/** Drop-in price of one credit, before and after the prices change (offer-phase.ts). */
export const CREDIT_PRICE_USD: Record<OfferPhase, number> = { founding: 25, standard: 30 };

// Credit cost derivation.
//
// Momence does not expose a per-event credit cost — the Events API only returns
// a dollar `fixedPrice` — so an event's credit cost is its drop-in price divided
// by the price of one credit, rounded to the nearest whole credit (minimum 1).
//
// Sessions are repriced in Momence by hand, not at the moment the site switches,
// so either side of it some are listed at the other price. A price that is a
// whole number of credits only at the other price is read at that one.

/**
 * Credit cost for a given USD drop-in price. Returns null when the price is
 * unknown or non-positive so callers can omit the credits display entirely.
 */
export function creditsForPriceUsd(
  priceUsd: number | undefined | null,
  now: number = Date.now()
): number | null {
  if (priceUsd === undefined || priceUsd === null || priceUsd <= 0) return null;
  const phase = offerAt(now);
  const current = CREDIT_PRICE_USD[phase];
  const other = CREDIT_PRICE_USD[phase === 'founding' ? 'standard' : 'founding'];
  const creditPrice = priceUsd % current !== 0 && priceUsd % other === 0 ? other : current;
  return Math.max(1, Math.round(priceUsd / creditPrice));
}
