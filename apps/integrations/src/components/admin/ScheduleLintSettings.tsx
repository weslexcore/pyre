// What every schedule-lint rule shares (/admin/schedule-lint): which Momence
// tags mean which session type, how far ahead a check looks, and when the
// daily one runs. The server refuses a change a saved rule could not run with.

import { useState } from 'react';
import { formButtonClass } from '@/components/admin/ui';
import { type LintSettings, MAX_HORIZON_DAYS, MIN_HORIZON_DAYS } from '@/lib/schedule-lint/types';
import { cardClass, inputClass, labelClass, primaryButtonClass, SectionTitle } from './incidentUi';

interface DraftType {
  /** For React only; a name can be blank or change while it is typed. */
  id: number;
  type: string;
  /** As typed: "run, hiit". The server splits it. */
  tags: string;
}

interface Draft {
  types: DraftType[];
  horizonDays: string;
  runHourEt: number;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const hourLabel = (hour: number): string =>
  `${hour % 12 === 0 ? 12 : hour % 12}:00 ${hour < 12 ? 'AM' : 'PM'}`;

export function ScheduleLintSettings({
  settings,
  specialEventType,
  disabled,
  saving,
  error,
  onSave,
}: {
  settings: LintSettings;
  specialEventType: string;
  disabled: boolean;
  saving: boolean;
  /** Why the last save was refused, shown beside the button that was pressed. */
  error: string | null;
  /** Resolves true once saved. */
  onSave: (settings: Record<string, unknown>) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);

  const startEdit = () =>
    setDraft({
      types: settings.tagTypes.map((t, id) => ({ id, type: t.type, tags: t.tags.join(', ') })),
      horizonDays: String(settings.horizonDays),
      runHourEt: settings.runHourEt,
    });

  const setType = (id: number, change: Partial<DraftType>) =>
    setDraft(
      (prev) =>
        prev && { ...prev, types: prev.types.map((t) => (t.id === id ? { ...t, ...change } : t)) }
    );

  const save = async () => {
    if (!draft) return;
    const saved = await onSave({
      tagTypes: draft.types.map(({ type, tags }) => ({ type, tags })),
      horizonDays: draft.horizonDays.trim() === '' ? null : Number(draft.horizonDays),
      runHourEt: draft.runHourEt,
    });
    if (saved) setDraft(null);
  };

  return (
    <section className="space-y-3">
      <SectionTitle note="What every rule below works from. The tags are this check's own: they don't change which confirmation email a guest gets.">
        Tags and timing
      </SectionTitle>
      <div className={cardClass}>
        {draft ? (
          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className={labelClass}>Session types and their Momence tags</legend>
              <p className="text-xs text-white/40">
                Separate tags with commas; capitals don't matter. If a session has tags from two
                types, the first tag on it decides. Any session with a {specialEventType} tag is a
                special event, whatever else it carries.
              </p>
              {draft.types.map((t) => {
                const fixed = t.type === specialEventType;
                return (
                  <div key={t.id} className="flex flex-wrap items-center gap-2 pb-4 sm:pb-0">
                    <div className="w-full sm:w-44">
                      <input
                        aria-label="Session type"
                        className={inputClass}
                        maxLength={60}
                        placeholder="Type"
                        readOnly={fixed}
                        value={t.type}
                        onChange={(e) => setType(t.id, { type: e.target.value })}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <input
                        aria-label={`Tags for ${t.type || 'the new type'}`}
                        className={inputClass}
                        placeholder="Tags"
                        value={t.tags}
                        onChange={(e) => setType(t.id, { tags: e.target.value })}
                      />
                    </div>
                    {!fixed && (
                      <button
                        type="button"
                        aria-label={`Remove ${t.type || 'the new type'}`}
                        className={formButtonClass}
                        onClick={() =>
                          setDraft({ ...draft, types: draft.types.filter((o) => o.id !== t.id) })
                        }
                      >
                        Remove
                      </button>
                    )}
                  </div>
                );
              })}
              <button
                type="button"
                className={formButtonClass}
                onClick={() =>
                  setDraft({
                    ...draft,
                    types: [
                      ...draft.types,
                      { id: Math.max(-1, ...draft.types.map((t) => t.id)) + 1, type: '', tags: '' },
                    ],
                  })
                }
              >
                Add a type
              </button>
            </fieldset>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="lint-horizon">
                  Days to look ahead
                </label>
                <input
                  id="lint-horizon"
                  type="number"
                  className={inputClass}
                  min={MIN_HORIZON_DAYS}
                  max={MAX_HORIZON_DAYS}
                  value={draft.horizonDays}
                  onChange={(e) => setDraft({ ...draft, horizonDays: e.target.value })}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="lint-hour">
                  Daily check (Eastern time)
                </label>
                <select
                  id="lint-hour"
                  className={inputClass}
                  value={draft.runHourEt}
                  onChange={(e) => setDraft({ ...draft, runHourEt: Number(e.target.value) })}
                >
                  {HOURS.map((hour) => (
                    <option key={hour} value={hour}>
                      {hourLabel(hour)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-[var(--pyre-red)]">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                className={primaryButtonClass}
                disabled={disabled}
                onClick={() => void save()}
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                className={formButtonClass}
                disabled={disabled}
                onClick={() => setDraft(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
                {settings.tagTypes.map((t) => (
                  <div key={t.type} className="contents">
                    <dt className="text-[var(--pyre-creme)] first-letter:uppercase">{t.type}</dt>
                    <dd className="text-white/60">{t.tags.join(', ')}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-white/60">
                Looks {settings.horizonDays} days ahead, every day at{' '}
                {hourLabel(settings.runHourEt)} Eastern
              </p>
            </div>
            <button
              type="button"
              aria-label="Edit tags and timing"
              className={formButtonClass}
              disabled={disabled}
              onClick={startEdit}
            >
              Edit
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
