// Makes or edits a segment: its name, the rules people have to match (all of
// them), how many that is right now, and who was added by hand.

import { useEffect, useId, useRef, useState } from 'react';
import { CloseIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { Field } from '@/components/admin/journeys/Field';
import { Modal, modalPanelClass } from '@/components/admin/Modal';
import {
  buttonClass,
  compactInputClass,
  goldButtonClass,
  iconButtonClass,
  inputClass,
} from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import type {
  AudienceCount,
  SegmentDto,
  SegmentOptions,
  SegmentPersonDto,
} from '@/lib/email/newsletter/api-types';
import {
  SEGMENT_LIMITS,
  type SegmentRules,
  sourceLabel,
} from '@/lib/email/newsletter/segment-rules';

const API = '/api/admin/subscribers';

const DAY_RULES = [
  { key: 'joinedWithinDays', before: 'Joined in the last', after: 'days', start: 30 },
  { key: 'joinedBeforeDays', before: 'Joined more than', after: 'days ago', start: 90 },
  { key: 'clickedWithinDays', before: 'Clicked an email in the last', after: 'days', start: 90 },
  {
    key: 'notClickedWithinDays',
    before: 'Has not clicked an email in the last',
    after: 'days',
    start: 180,
  },
] as const;

export function SegmentDialog({
  segment,
  subscriberIds,
  onClose,
  onSaved,
}: {
  /** The one being edited; null for a new one. */
  segment: SegmentDto | null;
  /** People to put in a new one by hand. */
  subscriberIds: string[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const headingId = useId();
  const nameId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(segment?.name ?? '');
  const [rules, setRules] = useState<SegmentRules>(segment?.rules ?? {});
  const [size, setSize] = useState<AudienceCount | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byHand = useCachedJson<{ people: SegmentPersonDto[] }>(
    segment ? `${API}/segment-people?segment=${segment.id}` : null,
    { freshMs: 0 }
  );
  const options = useCachedJson<SegmentOptions>(`${API}/segment-options`);
  const tags = options.data?.tags ?? [];
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const kept = byHand.data?.people.filter((p) => !removed.has(p.id)) ?? [];

  const set = (change: Partial<SegmentRules>) => {
    setRules((now) => {
      const next = { ...now, ...change };
      // A rule turned off is left out, not sent as undefined.
      return Object.fromEntries(
        Object.entries(next).filter(([, value]) => value !== undefined)
      ) as SegmentRules;
    });
  };

  const hasRules = Object.keys(rules).length > 0;
  const rulesJson = JSON.stringify(rules);
  // A blank or impossible number of days: nothing to count or save yet.
  const badDays = DAY_RULES.some(({ key }) => {
    const value = rules[key];
    return (
      value !== undefined &&
      !(Number.isInteger(value) && value >= 1 && value <= SEGMENT_LIMITS.days)
    );
  });
  const hasPeople = subscriberIds.length > 0 || kept.length > 0;

  // How many it matches, a moment after the rules stop changing.
  useEffect(() => {
    setSize(null);
    if (badDays) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const result = await sendJson<AudienceCount>(`${API}/segment-preview`, 'POST', {
          rules: JSON.parse(rulesJson),
          segmentId: segment?.id ?? null,
        });
        if (current) setSize(result);
      } catch {
        // The count is a help, not a step: saving says what is wrong.
      }
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [rulesJson, badDays, segment?.id]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (!segment) {
        const { id } = await sendJson<{ id: string }>(`${API}/segments`, 'POST', {
          name,
          rules,
          subscriberIds,
        });
        onSaved(id);
        return;
      }
      if (removed.size > 0) {
        await sendJson(`${API}/segment-people`, 'PATCH', {
          segmentId: segment.id,
          remove: [...removed],
        });
      }
      const change = {
        ...(name.trim() !== segment.name && { name }),
        ...(rulesJson !== JSON.stringify(segment.rules) && { rules }),
      };
      if (Object.keys(change).length > 0) {
        await sendJson(`${API}/segments`, 'PATCH', { id: segment.id, ...change });
      }
      onSaved(segment.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <Modal
      labelledBy={headingId}
      onClose={onClose}
      initialFocus={nameRef}
      panelClassName={`${modalPanelClass} max-h-[90dvh] max-w-lg overflow-y-auto`}
    >
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id={headingId} className="text-lg font-semibold">
          {segment ? 'Edit segment' : 'New segment'}
        </h2>
        <Field label="Name" htmlFor={nameId}>
          <input
            ref={nameRef}
            id={nameId}
            className={inputClass}
            value={name}
            maxLength={SEGMENT_LIMITS.name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1.5 font-medium">Who is in it</legend>
          <p className="text-xs text-white/45">
            People have to match every rule you tick. It keeps itself up to date.
          </p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={rules.list === 'volunteer'}
              onChange={(e) => set({ list: e.target.checked ? 'volunteer' : undefined })}
            />
            On the volunteer list
          </label>
          {DAY_RULES.map(({ key, before, after, start }) => {
            const value = rules[key];
            const on = value !== undefined;
            return (
              <div key={key} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => set({ [key]: e.target.checked ? start : undefined })}
                  />
                  {before}
                </label>
                <input
                  type="number"
                  min={1}
                  max={SEGMENT_LIMITS.days}
                  aria-label={`${before}, days`}
                  className={`${compactInputClass} w-20`}
                  disabled={!on}
                  value={on && value > 0 ? value : on ? '' : start}
                  onChange={(e) => set({ [key]: Number(e.target.value) })}
                />
                {after}
              </div>
            );
          })}
          <Choices
            title="Joined through"
            options={options.data?.sources ?? []}
            chosen={rules.sources ?? []}
            labelOf={sourceLabel}
            onChange={(sources) => set({ sources })}
          />
          <Choices
            title="Tagged"
            options={tags}
            chosen={rules.tags ?? []}
            onChange={(next) => set({ tags: next })}
          />
          <Choices
            title="Not tagged"
            options={tags}
            chosen={rules.withoutTags ?? []}
            onChange={(next) => set({ withoutTags: next })}
          />
          <Choices
            title="Came to an event tagged"
            options={options.data?.eventTags ?? []}
            chosen={rules.attendedTags ?? []}
            onChange={(next) => set({ attendedTags: next })}
          />
          <Choices
            title="Has not come to an event tagged"
            options={options.data?.eventTags ?? []}
            chosen={rules.notAttendedTags ?? []}
            onChange={(next) => set({ notAttendedTags: next })}
          />
          {options.data?.momenceFailed && (
            <p className="text-xs text-white/45">
              Momence's tags could not be read. Open this again to retry.
            </p>
          )}
        </fieldset>

        {subscriberIds.length > 0 && (
          <p className="text-sm">Plus the {subscriberIds.length} you ticked, whatever the rules.</p>
        )}
        {kept.length > 0 && (
          <div className="text-sm">
            <p className="mb-1.5 font-medium">Added by hand</p>
            <ul className="max-h-40 overflow-y-auto rounded border border-white/10">
              {kept.map((person) => (
                <li key={person.id} className="flex items-center justify-between gap-2 px-2 py-1">
                  <span className="truncate text-white/70">{person.email}</span>
                  <button
                    type="button"
                    className={iconButtonClass}
                    aria-label={`Take ${person.email} out`}
                    onClick={() => setRemoved((now) => new Set(now).add(person.id))}
                  >
                    <CloseIcon className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p role="status" className="text-sm text-white/60">
          {!hasRules && !hasPeople
            ? 'Tick a rule, or tick people on Subscribers and add them.'
            : size && hasRules
              ? `${size.subscribers} on the list match now${segment && segment.addedByHand > 0 ? ', with those added by hand' : ''}; a newsletter would reach ${size.reachable}.`
              : ' '}
        </p>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <div className="flex justify-end gap-2">
          <button type="button" className={buttonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={goldButtonClass}
            disabled={saving || !name.trim() || badDays || (!segment && !hasRules && !hasPeople)}
          >
            {saving ? 'Saving...' : 'Save segment'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** A rule that is any of a list, folded away until it is used. */
function Choices({
  title,
  options,
  chosen,
  labelOf = (option) => option,
  onChange,
}: {
  title: string;
  options: string[];
  chosen: string[];
  labelOf?: (option: string) => string;
  /** Undefined when nothing is ticked: the rule is off. */
  onChange: (next: string[] | undefined) => void;
}) {
  const [startsOpen] = useState(chosen.length > 0);
  // One that is gone from Momence can still be unticked.
  const all = [...new Set([...options, ...chosen])];
  if (all.length === 0) return null;
  return (
    <details open={startsOpen}>
      <summary className="cursor-pointer">
        {title}
        {chosen.length > 0 && <span className="text-white/45"> ({chosen.length})</span>}
      </summary>
      <fieldset
        aria-label={title}
        className="mt-2 grid max-h-48 gap-1.5 overflow-y-auto pl-4 sm:grid-cols-2"
      >
        {all.map((option) => (
          <label key={option} className="flex min-w-0 items-center gap-2 text-white/70">
            <input
              type="checkbox"
              checked={chosen.includes(option)}
              onChange={(e) => {
                const next = e.target.checked
                  ? [...chosen, option]
                  : chosen.filter((other) => other !== option);
                onChange(next.length > 0 ? next : undefined);
              }}
            />
            <span className="min-w-0 break-words">{labelOf(option)}</span>
          </label>
        ))}
      </fieldset>
    </details>
  );
}
