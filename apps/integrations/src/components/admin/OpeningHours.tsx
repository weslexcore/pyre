// The Opening hours tab (/admin/schedule/opening-hours): the regular week of
// core hours and the one-off open days and closures the shift sync plans
// shifts from, weeks past what Momence has on its calendar. Every change runs
// the sync (api/admin/opening-hours), and the answer says what it did to the
// board. Times are the hours the doors are open; the sync adds the set-up
// lead before and the shutdown after, as it does for Momence sessions.

import {
  type CoreHoursRule,
  formatClock,
  MAX_PLANNING_HORIZON_DAYS,
  MIN_PLANNING_HORIZON_DAYS,
  type ScheduleEvent,
} from '@pyre/schedule-core';
import { useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import {
  buttonClass,
  cardClass,
  compactInputClass,
  compactSelectClass,
  goldButtonClass,
  microLabelClass,
} from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';

const API = '/api/admin/opening-hours';

interface SyncSummary {
  created: number;
  updated: number;
  cancelled: number;
  flagged: number;
}

interface HoursState {
  coreHours: CoreHoursRule[];
  events: ScheduleEvent[];
  planningHorizonDays: number;
  horizonEnd: string;
  error?: string;
}

interface PostResponse extends Partial<HoursState> {
  ok: boolean;
  summary: string;
  sync: SyncSummary | { error: string } | null;
}

/** Monday first, matching the board. */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function describeSync(sync: PostResponse['sync']): string {
  if (!sync) return '';
  if ('error' in sync)
    return ` Updating the shifts failed (${sync.error}); the hourly sync will catch up.`;
  const parts = [
    sync.created ? `${sync.created} created` : null,
    sync.updated ? `${sync.updated} moved` : null,
    sync.cancelled ? `${sync.cancelled} cancelled` : null,
    sync.flagged ? `${sync.flagged} flagged for a look (already staffed)` : null,
  ].filter(Boolean);
  return parts.length ? ` Shifts: ${parts.join(', ')}.` : ' No shifts needed to change.';
}

function bounds(rule: CoreHoursRule): string | null {
  if (rule.startsOn && rule.endsOn) return `${rule.startsOn} to ${rule.endsOn}`;
  if (rule.startsOn) return `from ${rule.startsOn}`;
  if (rule.endsOn) return `until ${rule.endsOn}`;
  return null;
}

function fmtDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function OpeningHours() {
  const { data, error: loadError, setData } = useCachedJson<HoursState>(API);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const post = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await sendJson<PostResponse>(API, 'POST', body);
      if (res.coreHours && res.events) {
        setData({
          coreHours: res.coreHours,
          events: res.events,
          planningHorizonDays: res.planningHorizonDays ?? data?.planningHorizonDays ?? 56,
          horizonEnd: res.horizonEnd ?? data?.horizonEnd ?? '',
        });
      }
      invalidateJson('/api/admin/schedule-board');
      setNotice(`${res.summary}.${describeSync(res.sync)}`);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <p className="font-mono text-xs text-white/40">{loadError ?? 'Loading the opening hours…'}</p>
    );
  }

  return (
    <div className="space-y-6">
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {notice && (
        <p role="status" className="font-mono text-xs text-[var(--pyre-gold)]">
          {notice}
        </p>
      )}

      <section className={`${cardClass} space-y-3`}>
        <div>
          <h2 className="font-mono text-sm font-bold uppercase tracking-wide text-white/80">
            Core hours
          </h2>
          <p className="font-mono text-xs text-white/50">
            When the doors are open in a regular week. Shifts are planned from these through{' '}
            {fmtDate(data.horizonEnd)}, with set-up time before and shutdown after, alongside
            anything booked in Momence.
          </p>
        </div>
        <ul className="divide-y divide-white/5">
          {DAY_ORDER.map((day) => (
            <DayRow
              key={day}
              day={day}
              rules={data.coreHours.filter((r) => r.dayOfWeek === day)}
              busy={busy}
              onAdd={(fields) => post({ action: 'create-hours', dayOfWeek: day, ...fields })}
              onDelete={(id) => post({ action: 'delete-hours', id })}
            />
          ))}
        </ul>
      </section>

      <section className={`${cardClass} space-y-3`}>
        <div>
          <h2 className="font-mono text-sm font-bold uppercase tracking-wide text-white/80">
            One-off days
          </h2>
          <p className="font-mono text-xs text-white/50">
            Extra open hours on a date (a private event, a holiday opening), or a closure that takes
            that day's core hours away. A closure never cancels a Momence booking.
          </p>
        </div>
        {data.events.length === 0 ? (
          <p className="font-mono text-xs text-white/40">Nothing coming up.</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {data.events.map((event) => (
              <li key={event.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="w-28 font-mono text-xs text-white/70">{fmtDate(event.date)}</span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${
                    event.kind === 'open'
                      ? 'bg-[var(--pyre-gold)]/15 text-[var(--pyre-gold)]'
                      : 'bg-white/10 text-white/60'
                  }`}
                >
                  {event.kind === 'open' ? 'Open' : 'Closed'}
                </span>
                <span className="font-mono text-xs text-white/70">
                  {event.startsAt && event.endsAt
                    ? `${formatClock(event.startsAt)}–${formatClock(event.endsAt)}`
                    : 'All day'}
                </span>
                <span className="min-w-0 flex-1 text-sm text-[var(--pyre-creme)]">
                  {event.title}
                  {event.staffNeeded !== null && (
                    <span className="ml-2 font-mono text-xs text-white/50">
                      needs {event.staffNeeded}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => void post({ action: 'delete-event', id: event.id })}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <EventForm busy={busy} onAdd={(fields) => post({ action: 'create-event', ...fields })} />
      </section>

      <HorizonSetting
        value={data.planningHorizonDays}
        onSaved={(days, horizonEnd) => setData({ ...data, planningHorizonDays: days, horizonEnd })}
      />
    </div>
  );
}

function DayRow({
  day,
  rules,
  busy,
  onAdd,
  onDelete,
}: {
  day: number;
  rules: CoreHoursRule[];
  busy: boolean;
  onAdd: (fields: Record<string, unknown>) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [opensAt, setOpensAt] = useState('16:00');
  const [closesAt, setClosesAt] = useState('20:00');
  const [label, setLabel] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');

  const submit = async () => {
    const ok = await onAdd({
      opensAt,
      closesAt,
      label: label || null,
      startsOn: startsOn || null,
      endsOn: endsOn || null,
    });
    if (ok) {
      setAdding(false);
      setLabel('');
      setStartsOn('');
      setEndsOn('');
    }
  };

  return (
    <li className="space-y-2 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-24 font-mono text-xs font-bold uppercase tracking-wide text-white/60">
          {DAY_NAMES[day]}
        </span>
        {rules.length === 0 && <span className="font-mono text-xs text-white/30">Closed</span>}
        {rules.map((rule) => (
          <span
            key={rule.id}
            className="inline-flex items-center gap-1.5 rounded border border-white/10 bg-white/5 px-2 py-1 font-mono text-xs text-[var(--pyre-creme)]"
          >
            {formatClock(rule.opensAt)}–{formatClock(rule.closesAt)}
            {rule.label && <span className="text-white/50">{rule.label}</span>}
            {bounds(rule) && <span className="text-white/40">({bounds(rule)})</span>}
            <button
              type="button"
              className="text-white/40 hover:text-white disabled:opacity-40"
              disabled={busy}
              aria-label={`Remove ${DAY_NAMES[day]} ${formatClock(rule.opensAt)}–${formatClock(rule.closesAt)}`}
              onClick={() => void onDelete(rule.id)}
            >
              ×
            </button>
          </span>
        ))}
        {!adding && (
          <button type="button" className={buttonClass} onClick={() => setAdding(true)}>
            Add hours
          </button>
        )}
      </div>
      {adding && (
        <div className="flex flex-wrap items-end gap-2 pl-0 sm:pl-26">
          <label>
            <span className={microLabelClass}>Opens</span>
            <input
              type="time"
              className={compactInputClass}
              value={opensAt}
              onChange={(e) => setOpensAt(e.target.value)}
            />
          </label>
          <label>
            <span className={microLabelClass}>Closes</span>
            <input
              type="time"
              className={compactInputClass}
              value={closesAt}
              onChange={(e) => setClosesAt(e.target.value)}
            />
          </label>
          <label>
            <span className={microLabelClass}>Label (optional)</span>
            <input
              className={`${compactInputClass} w-36`}
              maxLength={80}
              placeholder="Open hours"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label>
            <span className={microLabelClass}>From (optional)</span>
            <input
              type="date"
              className={compactInputClass}
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </label>
          <label>
            <span className={microLabelClass}>Until (optional)</span>
            <input
              type="date"
              className={compactInputClass}
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </label>
          <button
            type="button"
            className={goldButtonClass}
            disabled={busy}
            onClick={() => void submit()}
          >
            Save
          </button>
          <button type="button" className={buttonClass} onClick={() => setAdding(false)}>
            Cancel
          </button>
        </div>
      )}
    </li>
  );
}

function EventForm({
  busy,
  onAdd,
}: {
  busy: boolean;
  onAdd: (fields: Record<string, unknown>) => Promise<boolean>;
}) {
  const [date, setDate] = useState('');
  const [kind, setKind] = useState<'open' | 'closed'>('closed');
  const [allDay, setAllDay] = useState(true);
  const [startsAt, setStartsAt] = useState('18:00');
  const [endsAt, setEndsAt] = useState('22:00');
  const [title, setTitle] = useState('');
  const [staffNeeded, setStaffNeeded] = useState('');

  const timed = kind === 'open' || !allDay;
  const submit = async () => {
    const ok = await onAdd({
      date,
      kind,
      title,
      startsAt: timed ? startsAt : null,
      endsAt: timed ? endsAt : null,
      staffNeeded: kind === 'open' && staffNeeded !== '' ? Number(staffNeeded) : null,
    });
    if (ok) {
      setTitle('');
      setStaffNeeded('');
    }
  };

  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-white/10 pt-3">
      <label>
        <span className={microLabelClass}>Date</span>
        <input
          type="date"
          className={compactInputClass}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      <label>
        <span className={microLabelClass}>Kind</span>
        <select
          className={compactSelectClass}
          value={kind}
          onChange={(e) => setKind(e.target.value as 'open' | 'closed')}
        >
          <option value="closed">Closed</option>
          <option value="open">Open (extra hours)</option>
        </select>
      </label>
      {kind === 'closed' && (
        <label className="flex items-center gap-1.5 pb-2 font-mono text-xs text-white/70">
          <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
          All day
        </label>
      )}
      {timed && (
        <>
          <label>
            <span className={microLabelClass}>From</span>
            <input
              type="time"
              className={compactInputClass}
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </label>
          <label>
            <span className={microLabelClass}>To</span>
            <input
              type="time"
              className={compactInputClass}
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </label>
        </>
      )}
      <label className="min-w-40 flex-1">
        <span className={microLabelClass}>What</span>
        <input
          className={`${compactInputClass} w-full`}
          maxLength={120}
          placeholder={kind === 'open' ? 'Private event' : 'Christmas Day'}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {kind === 'open' && (
        <label>
          <span className={microLabelClass}>People needed</span>
          <input
            type="number"
            min={0}
            max={20}
            inputMode="numeric"
            className={`${compactInputClass} w-20`}
            placeholder="Rules"
            value={staffNeeded}
            onChange={(e) => setStaffNeeded(e.target.value)}
          />
        </label>
      )}
      <button
        type="button"
        className={goldButtonClass}
        disabled={busy || !date || !title.trim()}
        onClick={() => void submit()}
      >
        Add
      </button>
    </div>
  );
}

function HorizonSetting({
  value,
  onSaved,
}: {
  value: number;
  onSaved: (days: number, horizonEnd: string) => void;
}) {
  const [days, setDays] = useState(String(value));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await sendJson('/api/admin/schedule-settings', 'POST', {
        key: 'planning_horizon_days',
        days: Number(days),
      });
      const fresh = await sendJson<HoursState>(API, 'GET');
      onSaved(fresh.planningHorizonDays, fresh.horizonEnd);
      setMessage('Saved. The next sync (within the hour) plans that far ahead.');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`${cardClass} space-y-2`}>
      <h2 className="font-mono text-sm font-bold uppercase tracking-wide text-white/80">
        How far ahead
      </h2>
      <p className="font-mono text-xs text-white/50">
        How many days ahead shifts are planned, from the core hours and from Momence. Admins only.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="number"
          min={MIN_PLANNING_HORIZON_DAYS}
          max={MAX_PLANNING_HORIZON_DAYS}
          inputMode="numeric"
          aria-label="Days ahead to plan shifts"
          className={`${compactInputClass} w-20`}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
        <span className="font-mono text-xs text-white/60">days</span>
        <button
          type="button"
          className={goldButtonClass}
          disabled={busy || Number(days) === value}
          onClick={() => void save()}
        >
          Save
        </button>
        {message && <span className="font-mono text-xs text-white/60">{message}</span>}
      </div>
    </section>
  );
}
