// Makes or edits one Pyre Agent routine (./AgentRoutines): what it asks, when
// it runs, which model answers, the tools its runs have and which of the
// changes it proposes apply without Apply.

import { easternDate } from '@pyre/schedule-core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  INTELLIGENCE_CHOICES,
  INTELLIGENCES,
  type Intelligence,
} from '@/lib/knowledge/intelligence';
import {
  type Cadence,
  cadence as cadenceFrom,
  describeCadence,
  type Frequency,
  formatHour,
  hoursOf,
  LAST_DAY,
  LAST_WEEK,
  MAX_EVERY,
  MAX_HOURS,
  nextRunAt,
  ROUTINE_LIMITS,
  ROUTINE_PRESETS,
  WEEKDAY_NAMES,
} from '@/lib/pyre-agent/cadence';
import {
  ROUTINE_APPROVAL_CHOICES,
  ROUTINE_APPROVALS,
  type RoutineApproval,
  TOOL_GROUP_CHOICES,
  type ToolGroup,
  toolGroupOfKind,
} from '@/lib/pyre-agent/chat-capabilities';
import type { ActionKind, AgentPreferences } from '@/lib/pyre-agent/types';
import { ActionKindList, CheckRow } from './ActionKindList';
import { CloseIcon } from './ChatIcons';
import { IconTip } from './IconTip';
import { formatWhen } from './routinesUi';
import { buttonClass, goldButtonClass, iconButtonClass, labelClass } from './ui';

export interface RoutineDraft {
  id: string | null;
  title: string;
  prompt: string;
  cadence: Cadence;
  intelligence: Intelligence;
  toolsOff: ToolGroup[];
  approval: RoutineApproval;
  autoApprove: ActionKind[];
}

/** What the person's pages and settings allow a routine (GET /api/admin/agent-routines). */
export interface RoutineOptions extends AgentPreferences {
  tools: ToolGroup[];
  kinds: ActionKind[];
}

const inputClass =
  'w-full rounded border border-white/10 bg-white/5 px-3 py-2 text-sm text-[var(--pyre-creme)] placeholder-white/30 focus:border-white/30 focus:outline-none [&>option]:bg-[var(--pyre-black)]';

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const HOURS = range(0, 23);
const UNITS = { daily: 'days', weekly: 'weeks', monthly: 'months' } as const;
const MONTH_WEEKS = ['First', 'Second', 'Third', 'Fourth', 'Last'];

/** The usual schedules, by name; anything else is Custom. */
const REPEATS = {
  daily: { label: 'Every day', frequency: 'daily', every: 1 },
  weekly: { label: 'Every week', frequency: 'weekly', every: 1 },
  biweekly: { label: 'Every 2 weeks', frequency: 'weekly', every: 2 },
  monthly: { label: 'Every month', frequency: 'monthly', every: 1 },
  manual: { label: 'Not scheduled (Run now only)', frequency: 'manual', every: 1 },
} as const satisfies Record<string, { label: string; frequency: Frequency; every: number }>;
type Repeat = keyof typeof REPEATS;

function repeatOf(value: Cadence): Repeat | 'custom' {
  const every = value.every ?? 1;
  return (
    (Object.keys(REPEATS) as Repeat[]).find(
      (key) => REPEATS[key].frequency === value.frequency && REPEATS[key].every === every
    ) ?? 'custom'
  );
}

export function RoutineForm({
  draft,
  options,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  draft: RoutineDraft;
  /** Null until they are loaded. */
  options: RoutineOptions | null;
  saving: boolean;
  onChange: (draft: RoutineDraft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  // Opened from a row further down the page: bring it into view.
  // (In braces: newer browsers return a promise, which is no effect's cleanup.)
  useEffect(() => {
    form.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const { cadence } = draft;
  const noDays = cadence.frequency === 'weekly' && cadence.weekdays.length === 0;
  const next = nextRunAt(cadence, new Date());
  const set = (patch: Partial<RoutineDraft>) => onChange({ ...draft, ...patch });

  return (
    <form
      ref={form}
      className="scroll-mt-24 space-y-5 rounded border border-white/10 bg-white/[0.03] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <h2 className="font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]">
        {draft.id ? 'Edit routine' : 'New routine'}
      </h2>
      {!draft.id && (
        <div>
          <span className={labelClass}>Start from</span>
          <div className="flex flex-wrap gap-2">
            {ROUTINE_PRESETS.map((preset) => (
              <button
                key={preset.title}
                type="button"
                className={buttonClass}
                onClick={() => set({ ...preset, cadence: { ...preset.cadence } })}
              >
                {preset.title}
              </button>
            ))}
          </div>
        </div>
      )}
      <div>
        <label htmlFor="routine-title" className={labelClass}>
          Name
        </label>
        <input
          id="routine-title"
          className={inputClass}
          value={draft.title}
          maxLength={ROUTINE_LIMITS.title}
          placeholder="Weekly shift notes summary"
          onChange={(e) => set({ title: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor="routine-prompt" className={labelClass}>
          What to ask Pyre Agent
        </label>
        <textarea
          id="routine-prompt"
          className={`${inputClass} min-h-32`}
          value={draft.prompt}
          maxLength={ROUTINE_LIMITS.prompt}
          placeholder="Summarize every shift note from the past week for our team update…"
          onChange={(e) => set({ prompt: e.target.value })}
        />
        <p className="mt-1 text-[11px] text-white/35">
          It runs as you, from what you can see when it runs, and nobody is there to answer
          follow-up questions, so say everything it needs. {draft.prompt.length}/
          {ROUTINE_LIMITS.prompt}
        </p>
      </div>

      <ScheduleFields value={cadence} onChange={(value) => set({ cadence: value })} />
      <p className="text-xs text-white/50" aria-live="polite">
        {noDays
          ? 'Pick at least one day.'
          : `${describeCadence(cadence)}${next ? ` — next run ${formatWhen(next)}` : ''}`}
      </p>

      <div className="sm:max-w-xs">
        <label htmlFor="routine-model" className={labelClass}>
          Model
        </label>
        <select
          id="routine-model"
          className={inputClass}
          value={draft.intelligence}
          onChange={(e) => set({ intelligence: e.target.value as Intelligence })}
        >
          {INTELLIGENCES.map((level) => (
            <option key={level} value={level}>
              {INTELLIGENCE_CHOICES[level].model}: {INTELLIGENCE_CHOICES[level].hint}
            </option>
          ))}
        </select>
      </div>

      {options && <CapabilityFields draft={draft} options={options} onChange={set} />}

      <div className="flex gap-2">
        <button
          type="submit"
          className={goldButtonClass}
          disabled={saving || noDays || !draft.title.trim() || !draft.prompt.trim()}
        >
          {saving ? 'Saving…' : draft.id ? 'Save' : 'Create routine'}
        </button>
        <button type="button" className={buttonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {children}
    </div>
  );
}

function ScheduleFields({
  value,
  onChange,
}: {
  value: Cadence;
  onChange: (value: Cadence) => void;
}) {
  // Custom stays open even while what it says is one of the usual ones.
  const [custom, setCustom] = useState(() => repeatOf(value) === 'custom');
  const repeat = custom ? 'custom' : repeatOf(value);
  const every = value.every ?? 1;
  const hours = hoursOf(value);
  const { frequency } = value;

  const set = (patch: Partial<Parameters<typeof cadenceFrom>[0]>) => {
    const merged = { ...value, ...patch };
    onChange(
      cadenceFrom({
        ...merged,
        // Counting every so many needs somewhere to count from.
        startDate: merged.startDate ?? easternDate(new Date()),
        every:
          merged.frequency === 'manual'
            ? 1
            : Math.min(merged.every ?? 1, MAX_EVERY[merged.frequency]),
      })
    );
  };
  const setHours = (all: number[]) => {
    const [hour, ...moreHours] = [...new Set(all)].sort((a, b) => a - b);
    set({ hour, moreHours });
  };
  const onFrequency = (to: Frequency, count: number) =>
    set({
      frequency: to,
      every: count,
      // A weekday of the month is one day; a week needs at least one.
      weekdays: value.weekdays.length > 0 ? value.weekdays : [1],
      monthDay: value.monthDay ?? 1,
      monthWeek: null,
    });

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="routine-repeats" label="Repeats">
          <select
            id="routine-repeats"
            className={inputClass}
            value={repeat}
            onChange={(e) => {
              const choice = e.target.value as Repeat | 'custom';
              setCustom(choice === 'custom');
              if (choice === 'custom') {
                if (frequency === 'manual') onFrequency('weekly', 1);
              } else onFrequency(REPEATS[choice].frequency, REPEATS[choice].every);
            }}
          >
            {(Object.keys(REPEATS) as Repeat[]).map((key) => (
              <option key={key} value={key}>
                {REPEATS[key].label}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
        </Field>
        {custom && frequency !== 'manual' && (
          <Field id="routine-every" label="Every">
            <div className="flex gap-2">
              <select
                id="routine-every"
                className={inputClass}
                value={every}
                onChange={(e) => set({ every: Number(e.target.value) })}
              >
                {range(1, MAX_EVERY[frequency]).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                aria-label="Days, weeks or months"
                className={inputClass}
                value={frequency}
                onChange={(e) => onFrequency(e.target.value as Frequency, every)}
              >
                {Object.entries(UNITS).map(([key, unit]) => (
                  <option key={key} value={key}>
                    {unit}
                  </option>
                ))}
              </select>
            </div>
          </Field>
        )}
        {every > 1 && (
          <Field id="routine-start" label="Starting">
            <input
              id="routine-start"
              type="date"
              required
              className={`${inputClass} [color-scheme:dark]`}
              value={value.startDate ?? ''}
              onChange={(e) => e.target.value && set({ startDate: e.target.value })}
            />
          </Field>
        )}
        {frequency === 'monthly' && (
          <Field id="routine-month-on" label="On the">
            <div className="flex gap-2">
              <select
                id="routine-month-on"
                className={inputClass}
                value={value.monthWeek ?? 'date'}
                onChange={(e) =>
                  e.target.value === 'date'
                    ? set({ monthWeek: null, monthDay: value.monthDay ?? 1 })
                    : set({
                        monthWeek: Number(e.target.value),
                        monthDay: null,
                        weekdays: [value.weekdays[0] ?? 1],
                      })
                }
              >
                <option value="date">Date</option>
                {MONTH_WEEKS.map((name, i) => (
                  <option key={name} value={i + 1 === MONTH_WEEKS.length ? LAST_WEEK : i + 1}>
                    {name}
                  </option>
                ))}
              </select>
              {value.monthWeek ? (
                <select
                  aria-label="Day of the week"
                  className={inputClass}
                  value={value.weekdays[0]}
                  onChange={(e) => set({ weekdays: [Number(e.target.value)] })}
                >
                  {WEEKDAY_NAMES.map((name, day) => (
                    <option key={name} value={day}>
                      {name}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  aria-label="Day of the month"
                  className={inputClass}
                  value={value.monthDay ?? 1}
                  onChange={(e) => set({ monthDay: Number(e.target.value) })}
                >
                  {range(1, LAST_DAY).map((day) => (
                    <option key={day} value={day}>
                      {day === LAST_DAY ? 'Last day' : day}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </Field>
        )}
      </div>

      {frequency === 'weekly' && (
        <fieldset>
          <legend className={labelClass}>On</legend>
          <div className="flex flex-wrap gap-2">
            {WEEKDAY_NAMES.map((name, day) => {
              const on = value.weekdays.includes(day);
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={on}
                  className={on ? goldButtonClass : buttonClass}
                  onClick={() =>
                    set({
                      weekdays: on
                        ? value.weekdays.filter((d) => d !== day)
                        : [...value.weekdays, day].sort((a, b) => a - b),
                    })
                  }
                >
                  {name.slice(0, 3)}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {frequency !== 'manual' && (
        <fieldset>
          <legend className={labelClass}>At (Eastern)</legend>
          <div className="flex flex-wrap items-center gap-2">
            {hours.map((hour, index) => (
              <span key={hour} className="inline-flex items-center gap-1">
                <select
                  aria-label={hours.length > 1 ? `Time ${index + 1}` : 'Time'}
                  className={`${inputClass} !w-auto`}
                  value={hour}
                  onChange={(e) =>
                    setHours(hours.map((h) => (h === hour ? Number(e.target.value) : h)))
                  }
                >
                  {HOURS.filter((h) => h === hour || !hours.includes(h)).map((h) => (
                    <option key={h} value={h}>
                      {formatHour(h)}
                    </option>
                  ))}
                </select>
                {hours.length > 1 && (
                  <IconTip label={`Remove ${formatHour(hour)}`}>
                    <button
                      type="button"
                      className={iconButtonClass}
                      aria-label={`Remove ${formatHour(hour)}`}
                      onClick={() => setHours(hours.filter((h) => h !== hour))}
                    >
                      <CloseIcon className="h-3 w-3" />
                    </button>
                  </IconTip>
                )}
              </span>
            ))}
            {hours.length < MAX_HOURS && (
              <button
                type="button"
                className={buttonClass}
                onClick={() => {
                  // The next free hour after the last one, round the clock.
                  const last = hours[hours.length - 1];
                  const free = range(1, 23)
                    .map((n) => (last + n) % 24)
                    .find((h) => !hours.includes(h));
                  if (free !== undefined) setHours([...hours, free]);
                }}
              >
                Add a time
              </button>
            )}
          </div>
        </fieldset>
      )}
    </div>
  );
}

function CapabilityFields({
  draft,
  options,
  onChange,
}: {
  draft: RoutineDraft;
  options: RoutineOptions;
  onChange: (patch: Partial<RoutineDraft>) => void;
}) {
  const { toolsOff, approval, autoApprove } = draft;
  // What a switched-off tool could change is never proposed, so not asked about.
  const kinds = options.kinds.filter((kind) => {
    const group = toolGroupOfKind(kind);
    return !group || !toolsOff.includes(group);
  });
  const flip = <T,>(list: T[], item: T, on: boolean): T[] =>
    on ? [...list.filter((x) => x !== item), item] : list.filter((x) => x !== item);

  return (
    <>
      <fieldset>
        <legend className={labelClass}>Tools it can use</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {options.tools.map((group) => (
            <CheckRow
              key={group}
              label={TOOL_GROUP_CHOICES[group].label}
              hint={TOOL_GROUP_CHOICES[group].hint}
              checked={!toolsOff.includes(group)}
              onChange={(on) => onChange({ toolsOff: flip(toolsOff, group, !on) })}
            />
          ))}
        </div>
        <p className="mt-1.5 text-[11px] text-white/35">
          SOPs, checklists, photos, messages and what it remembers about you are always available.
        </p>
      </fieldset>

      <fieldset>
        <legend className={labelClass}>Changes it proposes</legend>
        <div className="grid gap-1.5 sm:grid-cols-3">
          {ROUTINE_APPROVALS.map((choice) => (
            <CheckRow
              key={choice}
              radio="routine-approval"
              label={ROUTINE_APPROVAL_CHOICES[choice].label}
              hint={
                choice === 'settings'
                  ? `Auto-approve is ${options.autoApprove ? 'on' : 'off'} in your settings`
                  : ROUTINE_APPROVAL_CHOICES[choice].hint
              }
              checked={approval === choice}
              onChange={() => onChange({ approval: choice })}
            />
          ))}
        </div>
        {approval === 'chosen' && (
          <fieldset className="mt-3 rounded border border-white/10 p-3">
            <legend className="px-1 text-sm text-[var(--pyre-creme)]">Apply without asking</legend>
            <p className="text-xs text-white/50">
              Made as you, as soon as it proposes them, with nobody watching. This counts for this
              routine even for changes your settings always ask about.
            </p>
            <ActionKindList
              kinds={kinds}
              checked={(kind) => autoApprove.includes(kind)}
              onToggle={(kind, on) => onChange({ autoApprove: flip(autoApprove, kind, on) })}
            />
          </fieldset>
        )}
      </fieldset>
    </>
  );
}
