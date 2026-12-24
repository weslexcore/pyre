// The reminder picker's quick picks: the ones everyone gets, then the
// viewer's own, then a plus to add one. Their own are on every card they
// open, on any device (api/admin/reminder-presets), each with an x to
// remove it.

import { useId, useState } from 'react';
import { REMINDER_UNITS, type ReminderUnit } from '@/lib/boards/reminder';
import {
  BUILT_IN_PRESETS,
  parsePreset,
  presetAt,
  presetLabel,
  REMINDER_PRESETS_API,
  type SavedReminderPreset,
  samePreset,
  unitTakesTime,
} from '@/lib/boards/reminder-presets';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { optimistic } from '@/lib/client/optimistic';
import { CheckIcon, CloseIcon, PlusIcon } from '../ChatIcons';
import { inputBaseClass } from '../goalsUi';
import { IconTip } from '../IconTip';
import { iconButtonClass } from '../ui';

const boxClass =
  'rounded border border-white/10 font-mono text-[11px] text-white/70 hover:border-white/25';
const pickClass = 'px-2 py-1 hover:text-white';

interface Payload {
  presets: SavedReminderPreset[];
}

/** The viewer's own picks, read once the card opens so they are there when the menu is. */
export function useReminderPresets() {
  const { data, setData } = useCachedJson<Payload>(REMINDER_PRESETS_API);
  const [error, setError] = useState<string | null>(null);
  const saved = data?.presets ?? [];
  const change = (update: (presets: SavedReminderPreset[]) => SavedReminderPreset[]) => {
    return (prev: Payload | null): Payload => ({ presets: update(prev?.presets ?? []) });
  };

  return {
    saved,
    error,
    clearError: () => setError(null),
    /** Shown at once; taken back, with the reason, if it is refused. */
    add: async (preset: Omit<SavedReminderPreset, 'id'>) => {
      setError(null);
      const pending = `pending-${presetLabel(preset)}`;
      await optimistic(
        setData,
        change((presets) => [...presets, { ...preset, id: pending }]),
        () => sendJson<{ preset: SavedReminderPreset }>(REMINDER_PRESETS_API, 'POST', preset),
        {
          reconcile: (current, result) =>
            change((presets) => presets.map((p) => (p.id === pending ? result.preset : p)))(
              current
            ),
          onError: setError,
        }
      );
    },
    remove: async (id: string) => {
      setError(null);
      await optimistic(
        setData,
        change((presets) => presets.filter((p) => p.id !== id)),
        () => sendJson(`${REMINDER_PRESETS_API}?id=${encodeURIComponent(id)}`, 'DELETE'),
        { onError: setError }
      );
    },
  };
}

export function ReminderPresets({
  presets,
  onPick,
}: {
  presets: ReturnType<typeof useReminderPresets>;
  /** A wall-clock time, Eastern. */
  onPick: (at: string) => void;
}) {
  const { saved, error, clearError, add, remove } = presets;
  const [adding, setAdding] = useState(false);
  const plusLabel = adding ? 'Never mind' : 'Add a quick pick';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {BUILT_IN_PRESETS.map((preset) => (
          <button
            key={presetLabel(preset)}
            type="button"
            className={`${boxClass} ${pickClass}`}
            onClick={() => onPick(presetAt(preset))}
          >
            {presetLabel(preset)}
          </button>
        ))}
        {saved.map((preset) => {
          const label = presetLabel(preset);
          return (
            <span key={preset.id} className={`${boxClass} inline-flex items-stretch`}>
              <button
                type="button"
                className={`${pickClass} pr-1`}
                onClick={() => onPick(presetAt(preset))}
              >
                {label}
              </button>
              <button
                type="button"
                aria-label={`Remove "${label}"`}
                title="Remove"
                // Not until the server has it: there is no id to remove yet.
                disabled={preset.id.startsWith('pending-')}
                className="flex w-6 items-center justify-center text-white/35 hover:text-white"
                onClick={() => void remove(preset.id)}
              >
                <CloseIcon className="h-2.5 w-2.5" />
              </button>
            </span>
          );
        })}
        <IconTip label={plusLabel}>
          <button
            type="button"
            aria-label={plusLabel}
            aria-expanded={adding}
            className={`${boxClass} flex h-[26px] w-[26px] items-center justify-center hover:text-white`}
            onClick={() => {
              clearError();
              setAdding(!adding);
            }}
          >
            {adding ? <CloseIcon className="h-3 w-3" /> : <PlusIcon className="h-3 w-3" />}
          </button>
        </IconTip>
      </div>
      {adding && (
        <NewPreset
          taken={(preset) => [...BUILT_IN_PRESETS, ...saved].some((p) => samePreset(p, preset))}
          onAdd={(preset) => {
            setAdding(false);
            void add(preset);
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function NewPreset({
  taken,
  onAdd,
}: {
  taken: (preset: Omit<SavedReminderPreset, 'id'>) => boolean;
  onAdd: (preset: Omit<SavedReminderPreset, 'id'>) => void;
}) {
  const errorId = useId();
  const [amount, setAmount] = useState('2');
  const [unit, setUnit] = useState<ReminderUnit>('day');
  const [time, setTime] = useState('09:00');
  const [error, setError] = useState<string | null>(null);
  const field = `${inputBaseClass} !px-2 !py-1.5 text-sm`;

  const save = () => {
    const parsed = parsePreset({ amount: Number(amount), unit, time });
    if (!parsed.ok) setError(parsed.error);
    else if (taken(parsed.value)) setError('That one is already here');
    else onAdd(parsed.value);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend does not sit in a flex row
    <div
      role="group"
      aria-label="New quick pick"
      className="rounded border border-white/10 bg-white/[0.03] p-2"
      onChange={() => setError(null)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || (e.target as HTMLElement).tagName !== 'INPUT') return;
        e.preventDefault();
        save();
      }}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-white/60">
        In
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={999}
          aria-label="How many"
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          className={`${field} w-14`}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <select
          aria-label="Unit"
          className={`${field} min-w-0 flex-1`}
          value={unit}
          onChange={(e) => setUnit(e.target.value as ReminderUnit)}
        >
          {REMINDER_UNITS.map((u) => (
            <option key={u} value={u}>
              {u}s
            </option>
          ))}
        </select>
        {unitTakesTime(unit) && (
          <>
            <span className="basis-full" aria-hidden="true" />
            at
            <input
              type="time"
              aria-label="Time of day (Eastern)"
              className={`${field} min-w-0 flex-1`}
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </>
        )}
        <IconTip label="Save the quick pick">
          <button
            type="button"
            aria-label="Save the quick pick"
            className={`${iconButtonClass} h-8 w-8 !border-[var(--pyre-gold)]/50 !text-[var(--pyre-gold)]`}
            onClick={save}
          >
            <CheckIcon />
          </button>
        </IconTip>
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
