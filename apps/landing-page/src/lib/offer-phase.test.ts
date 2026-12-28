import { expect, it } from 'vitest';
import { FOUNDING_DEADLINE } from './membership';
import { FOUNDING_ENDS_AT, offerAt } from './offer-phase';

const ENDS = Date.parse(FOUNDING_ENDS_AT);

it('sells the founding membership to the last moment, then the standard one', () => {
  expect(offerAt(ENDS - 1)).toBe('founding');
  expect(offerAt(ENDS)).toBe('standard');
});

it('ends at the close of the day the copy names, in Richmond', () => {
  const lastDay = new Date(ENDS - 1).toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
  });
  expect(lastDay).toBe(FOUNDING_DEADLINE);
  expect(new Date(ENDS).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })).toBe(
    '12:00:00 AM'
  );
});
