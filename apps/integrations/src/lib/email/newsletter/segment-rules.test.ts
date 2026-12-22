import { describe, expect, it } from 'vitest';
import { describeSegmentRules, parseSegmentRules } from './segment-rules';

describe('segment rules', () => {
  it('takes the rules Postgres reads, and none', () => {
    expect(parseSegmentRules({})).toEqual({ ok: true, rules: {} });
    const rules = { list: 'volunteer', sources: ['website_form'], joinedWithinDays: 30 };
    expect(parseSegmentRules(rules)).toEqual({ ok: true, rules });
  });

  it('refuses a rule Postgres would skip, which would widen the segment', () => {
    expect(parseSegmentRules({ clickedEver: true }).ok).toBe(false);
    expect(parseSegmentRules({ list: 'newsletter' }).ok).toBe(false);
    expect(parseSegmentRules({ sources: [] }).ok).toBe(false);
  });

  it.each([0, -1, 1.5, 100_000, '30'])('refuses %s days', (value) => {
    expect(parseSegmentRules({ joinedWithinDays: value }).ok).toBe(false);
  });

  it('says them in words', () => {
    expect(describeSegmentRules({})).toEqual([]);
    expect(
      describeSegmentRules({ sources: ['website_form', 'promo_popup'], notClickedWithinDays: 90 })
    ).toEqual([
      'Joined through website form or promo popup',
      'Has not clicked an email in the last 90 days',
    ]);
  });
});
