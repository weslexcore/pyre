import { describe, expect, it } from 'vitest';
import { FOUNDING_ENDS_AT, mapText, membershipPhase, phased, textAt } from './membershipPhase';

describe('membershipPhase', () => {
  const end = Date.parse(FOUNDING_ENDS_AT);

  it('switches at midnight Eastern at the end of Jan 6', () => {
    expect(end).toBe(Date.parse('2027-01-07T05:00:00Z'));
  });

  it('sells founding until the cutoff and regular from it on', () => {
    expect(membershipPhase(Date.parse('2026-12-31T23:59:59-05:00'))).toBe('founding');
    expect(membershipPhase(end - 1)).toBe('founding');
    expect(membershipPhase(end)).toBe('regular');
    expect(membershipPhase(Date.parse('2027-01-07T00:00:01-05:00'))).toBe('regular');
  });
});

describe('phased wording', () => {
  const text = phased('Founding Unlimited', 'Unlimited');

  it('picks the wording for a phase', () => {
    expect(textAt(text, 'founding')).toBe('Founding Unlimited');
    expect(textAt(text, 'regular')).toBe('Unlimited');
    expect(textAt('Same either way', 'regular')).toBe('Same either way');
  });

  it('builds on phased wording', () => {
    expect(mapText(text, (name) => `Join ${name}`)).toEqual(
      phased('Join Founding Unlimited', 'Join Unlimited')
    );
    expect(mapText('Unlimited', (name) => `Join ${name}`)).toBe('Join Unlimited');
  });
});
