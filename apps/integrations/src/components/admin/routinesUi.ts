// What the routines page (./AgentRoutines) and its form (./RoutineForm) share:
// which routines a filter and a search show, and how a date reads.

import type { RoutineView } from '@/lib/pyre-agent/cadence';

/** "Mon, Oct 20, 8:00 AM" on the studio's clock. */
export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

type Filterable = Pick<RoutineView, 'enabled' | 'title' | 'prompt'> & {
  cadence: Pick<RoutineView['cadence'], 'frequency'>;
  lastRun: Pick<NonNullable<RoutineView['lastRun']>, 'status'> | null;
};

/** It has a schedule, but is switched off; one with no schedule has nothing to pause. */
export function isPaused(routine: Filterable): boolean {
  return !routine.enabled && routine.cadence.frequency !== 'manual';
}

export const ROUTINE_FILTERS = [
  { value: 'all', label: 'All', has: () => true },
  {
    value: 'scheduled',
    label: 'Scheduled',
    has: (r) => r.enabled && r.cadence.frequency !== 'manual',
  },
  { value: 'paused', label: 'Paused', has: isPaused },
  { value: 'manual', label: 'Not scheduled', has: (r) => r.cadence.frequency === 'manual' },
  { value: 'running', label: 'Running now', has: (r) => r.lastRun?.status === 'running' },
  { value: 'answered', label: 'Last run answered', has: (r) => r.lastRun?.status === 'answered' },
  { value: 'failed', label: 'Last run failed', has: (r) => r.lastRun?.status === 'failed' },
] as const satisfies readonly {
  value: string;
  label: string;
  has: (routine: Filterable) => boolean;
}[];
export type RoutineFilter = (typeof ROUTINE_FILTERS)[number]['value'];

export function matchesFilter(routine: Filterable, filter: RoutineFilter): boolean {
  return ROUTINE_FILTERS.find((option) => option.value === filter)?.has(routine) ?? true;
}

/** Every word is in its name or its request. */
export function matchesSearch(routine: Filterable, query: string): boolean {
  const text = `${routine.title} ${routine.prompt}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
