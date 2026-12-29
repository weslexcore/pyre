import fc from 'fast-check';
import { expect, it } from 'vitest';
import { CREDIT_PRICE_USD, creditsForPriceUsd } from './credits';
import { FOUNDING_ENDS_AT } from './offer-phase';

const ENDS = Date.parse(FOUNDING_ENDS_AT);

it('reads a session of up to four credits right at the old price and the new, before and after the switch', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4 }),
      fc.constantFrom(...Object.values(CREDIT_PRICE_USD)),
      fc.integer({ min: -1e9, max: 1e9 }),
      (credits, creditPrice, sinceSwitch) => {
        expect(creditsForPriceUsd(credits * creditPrice, ENDS + sinceSwitch)).toBe(credits);
      }
    )
  );
});

it('rounds a price that is no whole number of credits, and never shows none', () => {
  expect(creditsForPriceUsd(45, ENDS - 1)).toBe(2);
  expect(creditsForPriceUsd(45, ENDS)).toBe(2);
  expect(creditsForPriceUsd(10, ENDS)).toBe(1);
  expect(creditsForPriceUsd(0, ENDS)).toBeNull();
});
