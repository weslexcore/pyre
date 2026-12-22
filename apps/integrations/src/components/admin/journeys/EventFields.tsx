// Which Momence event an event block is for, or which tags it goes by.
// The block's words start as {{eventTitle}} and the like, so choosing is
// enough; the preview beside the editor shows them filled in.

import { useId, useState } from 'react';
import { SearchSelect } from '@/components/admin/SearchSelect';
import { useCachedJson } from '@/lib/client/cachedJson';
import { detailsOf, eventsByTag } from '@/lib/email/events/fill';
import type { EmailEventOption } from '@/lib/email/events/source';
import { type EventBlock, type EventDetails, MAX_TAGGED_EVENTS } from '@/lib/email/journeys/schema';
import { buttonClass, compactInputClass, compactSelectClass, pillClass } from './journeyUi';

const eventLabel = (e: EventDetails) => `${e.title} (${e.date}, ${e.time})`;

/** Always offered, so a block can wait for one when none is on the schedule. */
const SPECIAL_EVENT_TAG = 'Special Event';

const sameTag = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function EventSource({
  block,
  note,
  onChange,
}: {
  block: EventBlock;
  /** What happens to the block if the event picked changes or passes. */
  note: string;
  onChange: (block: EventBlock) => void;
}) {
  const { data, error, reload } = useCachedJson<{ events: EmailEventOption[] }>(
    '/api/admin/email-events'
  );
  const byTag = block.tags !== null;
  return (
    <div className="flex flex-col gap-2">
      <fieldset className="flex flex-wrap gap-1">
        <legend className="sr-only">Which events</legend>
        <button
          type="button"
          aria-pressed={!byTag}
          className={pillClass(!byTag)}
          onClick={() => onChange({ ...block, tags: null, events: undefined })}
        >
          One event
        </button>
        <button
          type="button"
          aria-pressed={byTag}
          className={pillClass(byTag)}
          onClick={() => onChange({ ...block, tags: block.tags ?? [] })}
        >
          Upcoming by tag
        </button>
      </fieldset>
      {error && (
        <p role="alert" className="text-xs text-[var(--pyre-red)]">
          The events couldn't be loaded from Momence.{' '}
          <button type="button" className="underline" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      )}
      {!data && !error && <p className="text-xs text-white/40">Loading events...</p>}
      {byTag ? (
        <TagSource block={block} events={data?.events} onChange={onChange} />
      ) : (
        <EventPicker
          block={block}
          note={note}
          events={data?.events}
          onPick={(event) => onChange({ ...block, eventId: event.id, event })}
        />
      )}
    </div>
  );
}

function TagSource({
  block,
  events,
  onChange,
}: {
  block: EventBlock;
  events: EmailEventOption[] | undefined;
  onChange: (block: EventBlock) => void;
}) {
  const [typed, setTyped] = useState('');
  const chosen = block.tags ?? [];
  const offered: string[] = [];
  for (const tag of [SPECIAL_EVENT_TAG, ...chosen, ...(events ?? []).flatMap((e) => e.tags)]) {
    if (tag.trim() && !offered.some((t) => sameTag(t, tag))) offered.push(tag.trim());
  }
  const isOn = (tag: string) => chosen.some((t) => sameTag(t, tag));
  const setTags = (tags: string[]) => onChange({ ...block, tags });
  const add = () => {
    const tag = typed.trim();
    if (tag && !isOn(tag)) setTags([...chosen, tag]);
    setTyped('');
  };
  const found = events ? eventsByTag(events, block) : [];

  return (
    <div className="flex flex-col gap-2">
      <fieldset className="flex flex-wrap gap-1">
        <legend className="mb-1.5 text-xs text-white/60">Events with any of these tags</legend>
        {offered.map((tag) => (
          <button
            key={tag.toLowerCase()}
            type="button"
            aria-pressed={isOn(tag)}
            className={pillClass(isOn(tag))}
            onClick={() =>
              setTags(isOn(tag) ? chosen.filter((t) => !sameTag(t, tag)) : [...chosen, tag])
            }
          >
            {tag}
          </button>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${compactInputClass} min-w-56 flex-1`}
          aria-label="Another tag"
          placeholder="Another tag, as written in Momence"
          maxLength={100}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className={buttonClass} disabled={!typed.trim()} onClick={add}>
          Add tag
        </button>
        <label className="flex items-center gap-1.5 text-xs text-white/60">
          Show up to
          <select
            className={compactSelectClass}
            value={block.limit}
            onChange={(e) => onChange({ ...block, limit: Number(e.target.value) })}
          >
            {Array.from({ length: MAX_TAGGED_EVENTS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="text-xs text-white/50">
        {chosen.length === 0 ? (
          <p>Choose at least one tag.</p>
        ) : (
          <>
            {events && found.length === 0 && <p>No upcoming event has these tags right now.</p>}
            {found.length > 0 && (
              <>
                <p>Right now that is:</p>
                <ul className="my-1 list-disc pl-4">
                  {found.map((e) => (
                    <li key={e.id}>
                      {`${e.title} (${e.date}, ${e.hours ?? e.time})`}
                      {e.moreDates && `. ${e.moreDates}`}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p>
              Looked up again each time this sends. An event with several slots or days is shown
              once. Events the email already features are skipped, and with none to show, the block
              is left out.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function EventPicker({
  block,
  note,
  events,
  onPick,
}: {
  block: EventBlock;
  note: string;
  events: EmailEventOption[] | undefined;
  onPick: (event: EventDetails) => void;
}) {
  const id = useId();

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
