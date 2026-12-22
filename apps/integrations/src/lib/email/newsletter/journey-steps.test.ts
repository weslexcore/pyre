import { describe, expect, it } from 'vitest';
import type { PersonJourneyDto, PersonJourneyStepDto } from './api-types';
import { journeyMoments } from './journey-steps';

const journey = (over: Partial<PersonJourneyDto>): PersonJourneyDto => ({
  id: 'run',
  name: 'Welcome',
  status: 'active',
  exitReason: null,
  enrolledAt: '2026-12-01T10:00:00Z',
  endedAt: null,
  steps: [],
  next: null,
  ...over,
});
const step = (
  kind: PersonJourneyStepDto['kind'],
  day: number,
  name: string | null = null,
  detail = ''
): PersonJourneyStepDto => ({ kind, step: name, detail, at: `2026-12-0${day}T10:00:00Z` });
const labels = (over: Partial<PersonJourneyDto>) =>
  journeyMoments(journey(over)).map((moment) => moment.label);

describe('journeyMoments', () => {
  it('goes from entering to what comes next', () => {
    expect(
      labels({
        steps: [
          step('enrolled', 1, 'Hello'),
          step('sent', 2, 'Hello'),
          step('skipped', 3, 'Offer'),
        ],
        next: { step: 'Goodbye', at: '2026-12-09T10:00:00Z' },
      })
    ).toEqual(['Entered the journey', 'Sent "Hello"', 'Skipped "Offer"', 'Next: "Goodbye"']);
  });

  it('says once that a step waits, and again when the reason changes', () => {
    const waits = [
      step('enrolled', 1),
      step('deferred', 2, 'Hello', 'not due yet'),
      step('deferred', 3, 'Hello', 'not due yet'),
      step('deferred', 4, 'Hello', 'emailed recently'),
    ];
    expect(journeyMoments(journey({ steps: waits })).map((moment) => moment.notes)).toEqual([
      [],
      ['Not due yet'],
      ['Emailed recently'],
    ]);
  });

  it('knows the start and the end of a run the log missed', () => {
    const moments = journeyMoments(
      journey({ status: 'exited', exitReason: 'unsubscribed', endedAt: '2026-12-05T10:00:00Z' })
    );
    expect(moments.map((moment) => moment.label)).toEqual([
      'Entered the journey',
      'Left the journey',
    ]);
    expect(moments[1]).toMatchObject({ notes: ['Unsubscribed'], at: '2026-12-05T10:00:00Z' });
  });
});
