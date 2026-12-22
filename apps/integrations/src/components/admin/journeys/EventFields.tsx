// The fields of an event block: which Momence event it is, and the words
// around it. The words start as {{eventTitle}} and the like, so picking an
// event is enough; the preview beside the editor shows them filled in.

import { useId } from 'react';
import { SearchSelect } from '@/components/admin/SearchSelect';
import { useCachedJson } from '@/lib/client/cachedJson';
import { detailsOf } from '@/lib/email/events/fill';
import type { EmailEventOption } from '@/lib/email/events/source';
import type { EventBlock, EventDetails } from '@/lib/email/journeys/schema';

const eventLabel = (e: EventDetails) => `${e.title} (${e.date}, ${e.time})`;

export function EventPicker({
  block,
  note,
  onPick,
}: {
  block: EventBlock;
  /** What happens to the block if the event changes or passes. */
  note: string;
  onPick: (event: EventDetails) => void;
}) {
  const id = useId();
  const { data, error, reload } = useCachedJson<{ events: EmailEventOption[] }>(
    '/api/admin/email-events'
  );
  const events = data?.events;

  const picked = events?.find((e) => e.details.id === block.eventId)?.details ?? detailsOf(block);
  const options = (events ?? []).map(({ details, tags }) => ({
    value: String(details.id),
    label: eventLabel(details),
    hint: tags.join(', '),
  }));
  // The one already picked stays named after it leaves the schedule.
  if (block.eventId !== null && !options.some((o) => o.value === String(block.eventId))) {
    options.unshift({
      value: String(block.eventId),
      label: picked ? eventLabel(picked) : `Event ${block.eventId}`,
      hint: events ? 'No longer on the schedule' : '',
    });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs text-white/60">
        Which event
      </label>
      {error && (
        <p role="alert" className="text-xs text-[var(--pyre-red)]">
          The events couldn't be loaded from Momence.{' '}
          <button type="button" className="underline" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      )}
      {!events && !error && <p className="text-xs text-white/40">Loading events...</p>}
      {(events || options.length > 0) && (
        <SearchSelect
          id={id}
          options={options}
          value={block.eventId === null ? '' : String(block.eventId)}
          onChange={(value) => {
            const event = events?.find((e) => String(e.details.id) === value)?.details;
            if (event) onPick(event);
          }}
          placeholder="Type to find an event"
          emptyText="No upcoming event matches"
        />
      )}
      {picked && (
        <div className="flex items-start gap-2 text-xs text-white/50">
          {picked.imageUrl && (
            <img
              src={picked.imageUrl}
              alt=""
              className="h-12 w-20 shrink-0 rounded border border-white/10 object-cover"
            />
          )}
          <p>
            {!picked.imageUrl && 'This event has no picture in Momence. '}
            {!picked.description.trim() && 'This event has no description in Momence. '}
            {note}
          </p>
        </div>
      )}
    </div>
  );
}
