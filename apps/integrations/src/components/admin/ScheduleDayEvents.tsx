// One-off days from the opening hours (/admin/schedule/opening-hours) on a
// schedule day's heading: a closure ("Closed · Christmas Day", or the hours
// it covers) or extra open hours ("Open 6–10pm · Private event"). Used by the
// Week board and the month Calendar, beside the Payday badge.

import { formatClock, type ScheduleEvent } from '@pyre/schedule-core';

function when(event: ScheduleEvent): string | null {
  return event.startsAt && event.endsAt
    ? `${formatClock(event.startsAt)}–${formatClock(event.endsAt)}`
    : null;
}

/** What the badge says: "Closed", "Closed 12–4pm", "Open 6–10pm". */
export function dayEventLabel(event: ScheduleEvent): string {
  const verb = event.kind === 'closed' ? 'Closed' : 'Open';
  const hours = when(event);
  return hours ? `${verb} ${hours}` : verb;
}

const tone = (event: ScheduleEvent) =>
  event.kind === 'closed'
    ? 'bg-[var(--pyre-red)]/20 text-[var(--pyre-red)]'
    : 'bg-[var(--pyre-gold)]/15 text-[var(--pyre-gold)]';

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
          title={`${dayEventLabel(event)}: ${event.title}${event.notes ? ` (${event.notes})` : ''}`}
        >
          {compact ? dayEventLabel(event) : `${dayEventLabel(event)} · ${event.title}`}
        </span>
      ))}
    </>
  );
}

/** The events on one date, closures first. */
export function eventsOn(events: ScheduleEvent[] | undefined, date: string): ScheduleEvent[] {
  return (events ?? [])
    .filter((e) => e.date === date)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'closed' ? -1 : 1));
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
