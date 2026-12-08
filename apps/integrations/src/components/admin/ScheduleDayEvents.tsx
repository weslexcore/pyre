// Special days (the settings page's one-off and repeating days) on a schedule
// day's heading: a closure ("Closed · Christmas Day", or the hours it
// covers), extra open hours ("Open 6–10pm · Private event"), or a label
// ("Payday", "Staff meeting 2pm–3pm") in its own color. Used by the Week
// board and the month Calendar.

import { formatClock, type ScheduleEvent, type ScheduleEventColor } from '@pyre/schedule-core';

function when(event: ScheduleEvent): string | null {
  return event.startsAt && event.endsAt
    ? `${formatClock(event.startsAt)}–${formatClock(event.endsAt)}`
    : null;
}

/** What the badge says: "Closed", "Closed 12–4pm", "Open 6–10pm", or a label's own name. */
export function dayEventLabel(event: ScheduleEvent): string {
  const hours = when(event);
  if (event.kind === 'label') return hours ? `${event.title} ${hours}` : event.title;
  const verb = event.kind === 'closed' ? 'Closed' : 'Open';
  return hours ? `${verb} ${hours}` : verb;
}

/** Badge classes per color, written out whole so Tailwind keeps them. */
export const EVENT_COLOR_CLASSES: Record<ScheduleEventColor, string> = {
  gold: 'bg-[var(--pyre-gold)]/15 text-[var(--pyre-gold)]',
  sage: 'bg-[var(--pyre-sage)]/15 text-[var(--pyre-sage)]',
  red: 'bg-[var(--pyre-red)]/20 text-[var(--pyre-red)]',
  blue: 'bg-sky-400/15 text-sky-300',
  purple: 'bg-violet-400/15 text-violet-300',
  gray: 'bg-white/10 text-white/70',
};

/** The color a special day is drawn in: its own, or its kind's. */
export function eventColor(event: Pick<ScheduleEvent, 'kind' | 'color'>): ScheduleEventColor {
  return event.color ?? (event.kind === 'closed' ? 'red' : event.kind === 'open' ? 'gold' : 'gray');
}

const tone = (event: ScheduleEvent) => EVENT_COLOR_CLASSES[eventColor(event)];

export function ScheduleDayEvents({
  events,
  compact = false,
}: {
  events: ScheduleEvent[];
  /** The month calendar's tiny cell heading: verb and hours only, title on hover. */
  compact?: boolean;
}) {
  if (events.length === 0) return null;
  return (
    <>
      {events.map((event) => (
        <span
          key={event.id}
          className={
            compact
              ? `rounded-sm px-1 text-[9px] font-bold uppercase tracking-wide ${tone(event)}`
              : `rounded px-2 py-0.5 text-[10px] tracking-wide ${tone(event)}`
          }
          title={`${event.kind === 'label' ? dayEventLabel(event) : `${dayEventLabel(event)}: ${event.title}`}${event.notes ? ` (${event.notes})` : ''}`}
        >
          {compact || event.kind === 'label'
            ? dayEventLabel(event)
            : `${dayEventLabel(event)} · ${event.title}`}
        </span>
      ))}
    </>
  );
}

const KIND_ORDER = { closed: 0, open: 1, label: 2 } as const;

/** The events on one date: closures, then open hours, then labels. */
export function eventsOn(events: ScheduleEvent[] | undefined, date: string): ScheduleEvent[] {
  return (events ?? [])
    .filter((e) => e.date === date)
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/** The closures on a date that cover only part of it (an all-day one is the heading's badge). */
export function partClosuresOn(events: ScheduleEvent[] | undefined, date: string): ScheduleEvent[] {
  return eventsOn(events, date)
    .filter((e) => e.kind === 'closed' && e.startsAt !== null)
    .sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''));
}

/**
 * A part-day closure as a row among the day's shifts, at its time: the gap
 * the shifts around it leave reads as intended, not as missing cover.
 * `order` is its flex position in the shift list.
 */
export function ClosureRow({ event, order }: { event: ScheduleEvent; order: number }) {
  return (
    <div
      style={{ order }}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-dashed border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/[0.06] px-3 py-2"
    >
      <span className="font-mono text-xs font-bold uppercase tracking-wide text-[var(--pyre-red)]">
        {dayEventLabel(event)}
      </span>
      <span className="text-sm text-[var(--pyre-creme)]">{event.title}</span>
      {event.notes && <span className="text-xs text-white/50">{event.notes}</span>}
    </div>
  );
}
