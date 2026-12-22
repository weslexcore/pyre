import { describe, expect, it } from 'vitest';
import { DEFAULT_INTELLIGENCE, INTELLIGENCES, parseIntelligence } from './intelligence';

describe('parseIntelligence', () => {
  it('keeps the three levels', () => {
    for (const intelligence of INTELLIGENCES)
      expect(parseIntelligence(intelligence)).toBe(intelligence);
  });

  it('answers anything else at the default', () => {
    for (const raw of [undefined, null, '', 'HIGH', 'xhigh', 3, {}]) {
      expect(parseIntelligence(raw)).toBe(DEFAULT_INTELLIGENCE);
    }
  });
});
