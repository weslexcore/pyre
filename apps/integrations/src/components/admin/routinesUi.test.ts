import { describe, expect, it } from 'vitest';
import { matchesFilter, matchesSearch, ROUTINE_FILTERS } from './routinesUi';

const routine = (
  frequency: 'weekly' | 'manual',
  enabled: boolean,
  status?: 'running' | 'answered' | 'failed'
) => ({
  title: 'Weekly notes',
  prompt: 'Summarize the shift notes',
  enabled,
  cadence: { frequency },
  lastRun: status ? { status } : null,
});
const shownBy = (r: ReturnType<typeof routine>) =>
  ROUTINE_FILTERS.map((f) => f.value).filter((value) => matchesFilter(r, value));

describe('matchesFilter', () => {
  it('tells how it is scheduled apart from how it last went', () => {
    expect(shownBy(routine('weekly', true, 'failed'))).toEqual(['all', 'scheduled', 'failed']);
    expect(shownBy(routine('weekly', false, 'answered'))).toEqual(['all', 'paused', 'answered']);
  });

  it('never calls one with no schedule paused', () => {
    expect(shownBy(routine('manual', false))).toEqual(['all', 'manual']);
    expect(shownBy(routine('manual', true, 'running'))).toEqual(['all', 'manual', 'running']);
  });
});

describe('matchesSearch', () => {
  it('wants every word, from the name or the request', () => {
    expect(matchesSearch(routine('weekly', true), 'weekly SHIFT')).toBe(true);
    expect(matchesSearch(routine('weekly', true), 'weekly water')).toBe(false);
    expect(matchesSearch(routine('weekly', true), '  ')).toBe(true);
  });
});
