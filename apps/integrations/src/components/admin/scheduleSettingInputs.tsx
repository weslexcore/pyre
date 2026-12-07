// The number fields of the schedule settings page (/admin/schedule/settings):
// a minute count or a day count that saves when it loses focus or on Enter,
// and snaps back to the saved value when what's typed is out of range.

import { MAX_SHIFT_BUFFER_MIN } from '@pyre/schedule-core';
import { useEffect, useState } from 'react';
import { inputClass } from '@/components/admin/ui';

/**
 * One minute-count schedule setting: a number field that saves when it loses
 * focus or on Enter, and snaps back to the saved value if what's typed isn't
 * a whole number of minutes in range.
 */
export function MinutesSetting({
  label,
  value,
  disabled,
  onSave,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onSave: (minutes: number) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const minutes = Number(draft);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_SHIFT_BUFFER_MIN) {
      setDraft(String(value));
      return;
    }
    if (minutes !== value) void onSave(minutes);
  };

  return (
    <label className="flex flex-wrap items-center gap-2 font-mono text-xs text-white/70">
      <input
        type="number"
        min={0}
        max={MAX_SHIFT_BUFFER_MIN}
        step={5}
        inputMode="numeric"
        className={`${inputClass} w-20`}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      minutes — {label.toLowerCase()}
    </label>
  );
}

/**
 * One day-count schedule setting: like MinutesSetting — saves on blur or
 * Enter, snaps back if what's typed isn't a whole number of days in range.
 */
export function DaysSetting({
  label,
  value,
  min,
  max,
  disabled,
  onSave,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onSave: (days: number) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const days = Number(draft);
    if (!Number.isInteger(days) || days < min || days > max) {
      setDraft(String(value));
      return;
    }
    if (days !== value) void onSave(days);
  };

  return (
    <label className="flex flex-wrap items-center gap-2 font-mono text-xs text-white/70">
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        inputMode="numeric"
        className={`${inputClass} w-20`}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      days — {label.toLowerCase()}
    </label>
  );
}
