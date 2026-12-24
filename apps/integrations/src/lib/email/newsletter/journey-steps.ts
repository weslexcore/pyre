// Someone's way through a journey, as the moments of a timeline. Pure.

import { stepEventLabel } from '@/lib/email/journeys/reasons';
import type { PersonJourneyDto, PersonJourneyStepDto } from './api-types';

export interface JourneyMoment {
  label: string;
  at: string;
  tone: 'plain' | 'good' | 'bad' | 'next';
  notes: string[];
}

const TONES: Partial<Record<PersonJourneyStepDto['kind'], JourneyMoment['tone']>> = {
  sent: 'good',
  completed: 'good',
  exited: 'bad',
};

/** Oldest first, and what comes next last. */
export function journeyMoments(journey: PersonJourneyDto): JourneyMoment[] {
  const steps = journey.steps.filter((step, i) => {
    // A step that waits is looked at again and again: the first time says it.
    const before = journey.steps[i - 1];
    return !(
      step.kind === 'deferred' &&
      before?.kind === 'deferred' &&
      before.step === step.step &&
      before.detail === step.detail
    );
  });
  // The log is younger than the journeys, and a write to it may fail: the
  // enrollment itself knows when a run started and ended.
  if (!steps.some((step) => step.kind === 'enrolled')) {
    steps.unshift({ kind: 'enrolled', step: null, detail: '', at: journey.enrolledAt });
  }
  const ending = journey.status === 'active' ? null : journey.status;
  if (ending && journey.endedAt && !steps.some((step) => step.kind === ending)) {
    steps.push({
      kind: ending,
      step: null,
      detail: journey.exitReason ?? '',
      at: journey.endedAt,
    });
  }
  const moments = steps.map(
    ({ kind, step, detail, at }): JourneyMoment => ({
      label: stepEventLabel(kind, kind === 'enrolled' ? null : step),
      at,
      tone: TONES[kind] ?? 'plain',
      notes: detail ? [detail.charAt(0).toUpperCase() + detail.slice(1)] : [],
    })
  );
  if (journey.next) {
    moments.push({
      label: `Next: "${journey.next.step}"`,
      at: journey.next.at,
      tone: 'next',
      notes: [],
    });
  }
  return moments;
}
