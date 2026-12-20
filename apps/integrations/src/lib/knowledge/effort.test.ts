import { describe, expect, it } from 'vitest';
import { DEFAULT_EFFORT, EFFORTS, parseEffort } from './effort';

describe('parseEffort', () => {
  it('keeps the three levels', () => {
    for (const effort of EFFORTS) expect(parseEffort(effort)).toBe(effort);
  });

  it('answers anything else at the default', () => {
    for (const raw of [undefined, null, '', 'HIGH', 'xhigh', 3, {}]) {
      expect(parseEffort(raw)).toBe(DEFAULT_EFFORT);
    }
  });
});
