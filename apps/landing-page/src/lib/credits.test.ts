import fc from 'fast-check';
import { expect, it } from 'vitest';
import { CREDIT_PRICE_USD, creditsForPriceUsd } from './credits';
import { NEW_RATES_AT } from './offer-phase';

const CHANGE = Date.parse(NEW_RATES_AT);

it('reads a session of up to four credits right at the old price and the new, before and after the change', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4 }),
      fc.constantFrom(...Object.values(CREDIT_PRICE_USD)),
      fc.integer({ min: -1e9, max: 1e9 }),
      (credits, creditPrice, sinceChange) => {
        expect(creditsForPriceUsd(credits * creditPrice, CHANGE + sinceChange)).toBe(credits);
      }
    )
  );
});

it('rounds a price that is no whole number of credits, and never shows none', () => {
  expect(creditsForPriceUsd(45, CHANGE - 1)).toBe(2);
  expect(creditsForPriceUsd(45, CHANGE)).toBe(2);
  expect(creditsForPriceUsd(10, CHANGE)).toBe(1);
  expect(creditsForPriceUsd(0, CHANGE)).toBeNull();
});
