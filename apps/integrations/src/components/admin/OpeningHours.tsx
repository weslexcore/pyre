// The opening hours on the schedule settings page (/admin/schedule/settings): the regular week of
// core hours and the one-off open days and closures the shift sync plans
// shifts from, weeks past what Momence has on its calendar. Every change runs
// the sync (api/admin/opening-hours), and the answer says what it did to the
// board. Times are the hours the doors are open; the sync adds the set-up
// lead before and the shutdown after, as it does for Momence sessions.
// Each day can also hold shift slots: the exact shifts to run that day (time,
// head count, the people who usually work it). A day with slots gets its
// shifts from them instead of from padding its hours.
// Admins can also give a special day a pay rule (a multiplier or a set
// hourly rate) for hours worked on it; the timesheet prices those hours.

import {
  type CoreHoursRule,
  describePayRule,
  describeRepeat,
  formatClock,
  nextOccurrence,
  SCHEDULE_EVENT_COLORS,
  type ScheduleEvent,
  type ScheduleEventColor,
  type ShiftSlot,
  timeToMinutes,
  todayEastern,
} from '@pyre/schedule-core';
import { useState } from 'react';
import { CheckIcon, CloseIcon, EditIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import {
  buttonClass,
  cardClass,
  compactInputClass,
  compactSelectClass,
  goldButtonClass,
  iconButtonClass,
  microLabelClass,
} from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { EVENT_COLOR_CLASSES, eventColor } from './ScheduleDayEvents';

const API = '/api/admin/opening-hours';

interface SyncSummary {
  created: number;
  updated: number;
  cancelled: number;
  flagged: number;
}

interface RosterPerson {
  id: string;
  name: string;
}

interface HoursState {
  coreHours: CoreHoursRule[];
  slots: ShiftSlot[];
  roster: RosterPerson[];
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

export function OpeningHours({ isAdmin = false }: { isAdmin?: boolean }) {
  const { data, error: loadError, setData } = useCachedJson<HoursState>(API);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The special day open for editing in place, if any.
  const [editingEvent, setEditingEvent] = useState<string | null>(null);

  const post = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await sendJson<PostResponse>(API, 'POST', body);
      if (res.coreHours && res.events) {
        setData({
          coreHours: res.coreHours,
          slots: res.slots ?? data?.slots ?? [],
          roster: res.roster ?? data?.roster ?? [],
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
            When the doors are open in a regular week, and the shifts that staff each day. Shifts
            are planned through {fmtDate(data.horizonEnd)}. A day with shift slots gets exactly
            those shifts; a day without them gets shifts padded from its hours (set-up before,
            shutdown after). Anything booked in Momence outside them still gets covered.
          </p>
        </div>
        <ul className="divide-y divide-white/5">
          {DAY_ORDER.map((day) => (
            <DayRow
              key={day}
              day={day}
              rules={data.coreHours.filter((r) => r.dayOfWeek === day)}
              slots={(data.slots ?? []).filter((s) => s.dayOfWeek === day)}
              roster={data.roster ?? []}
              busy={busy}
              onAdd={(fields) => post({ action: 'create-hours', dayOfWeek: day, ...fields })}
              onDelete={(id) => post({ action: 'delete-hours', id })}
              onSaveSlot={(fields, id) =>
                post(
                  id
                    ? { action: 'update-slot', id, ...fields }
                    : { action: 'create-slot', dayOfWeek: day, ...fields }
                )
              }
              onDeleteSlot={(id) => post({ action: 'delete-slot', id })}
            />
          ))}
        </ul>
      </section>

      <section className={`${cardClass} space-y-3`}>
        <div>
          <h2 className="font-mono text-sm font-bold uppercase tracking-wide text-white/80">
            Special days
          </h2>
          <p className="font-mono text-xs text-white/50">
            Days that differ from the regular week, once or on repeat: extra open hours (a private
            event, a holiday opening), a closure that takes that day's hours and slots away, or a
            label that just marks the day on the schedule (Payday, an inventory count). A closure
            also overrides Momence: anything booked to start while you're closed gets no shift
            (cancel it in Momence too).
          </p>
        </div>
        {data.events.length === 0 ? (
          <p className="font-mono text-xs text-white/40">Nothing coming up.</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {data.events.map((event) => {
              if (editingEvent === event.id) {
                return (
                  <li key={event.id} className="py-2">
                    <EventForm
                      event={event}
                      isAdmin={isAdmin}
                      busy={busy}
                      onCancel={() => setEditingEvent(null)}
                      onSave={async (fields) => {
                        const ok = await post({ action: 'update-event', id: event.id, ...fields });
                        if (ok) setEditingEvent(null);
                        return ok;
                      }}
                    />
                  </li>
                );
              }
              const repeat = describeRepeat(event);
              const next = repeat ? nextOccurrence(event, todayEastern()) : null;
              return (
                <li key={event.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="w-28 font-mono text-xs text-white/70">
                    {repeat ? (next ? `Next ${fmtDate(next)}` : 'Ended') : fmtDate(event.date)}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${
                      EVENT_COLOR_CLASSES[eventColor(event)]
                    }`}
                  >
                    {event.kind === 'open' ? 'Open' : event.kind === 'closed' ? 'Closed' : 'Label'}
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
                    {event.pay && (
                      <span className="ml-2 font-mono text-xs text-[var(--pyre-gold)]">
                        pays {describePayRule(event.pay)}
                      </span>
                    )}
                    {repeat && (
                      <span className="block font-mono text-xs text-white/50">
                        Repeats {repeat}
                      </span>
                    )}
                  </span>
                  <span className="flex gap-1.5">
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => setEditingEvent(event.id)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => void post({ action: 'delete-event', id: event.id })}
                    >
                      Remove
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <div className="border-t border-white/10 pt-3">
          <EventForm
            isAdmin={isAdmin}
            busy={busy}
            onSave={(fields) => post({ action: 'create-event', ...fields })}
          />
        </div>
      </section>
    </div>
  );
}

function DayRow({
  day,
  rules,
  slots,
  roster,
  busy,
  onAdd,
  onDelete,
  onSaveSlot,
  onDeleteSlot,
}: {
  day: number;
  rules: CoreHoursRule[];
  slots: ShiftSlot[];
  roster: RosterPerson[];
  busy: boolean;
  onAdd: (fields: Record<string, unknown>) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  onSaveSlot: (fields: Record<string, unknown>, id?: string) => Promise<boolean>;
  onDeleteSlot: (id: string) => Promise<boolean>;
}) {
  const [editingSlot, setEditingSlot] = useState<string | 'new' | null>(null);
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
            <IconTip label="Remove these hours">
              <button
                type="button"
                className="text-white/40 hover:text-white disabled:opacity-40"
                disabled={busy}
                aria-label={`Remove ${DAY_NAMES[day]} ${formatClock(rule.opensAt)}–${formatClock(rule.closesAt)}`}
                onClick={() => void onDelete(rule.id)}
              >
                ×
              </button>
            </IconTip>
          </span>
        ))}
        {!adding && (
          <button type="button" className={buttonClass} onClick={() => setAdding(true)}>
            Add hours
          </button>
        )}
        {editingSlot === null && (
          <button type="button" className={buttonClass} onClick={() => setEditingSlot('new')}>
            Add shift slot
          </button>
        )}
      </div>
      {(slots.length > 0 || editingSlot === 'new') && (
        <ul className="space-y-1.5 sm:pl-26">
          {slots.map((slot) =>
            editingSlot === slot.id ? (
              <li key={slot.id}>
                <SlotEditor
                  slot={slot}
                  roster={roster}
                  busy={busy}
                  onCancel={() => setEditingSlot(null)}
                  onSave={async (fields) => {
                    const ok = await onSaveSlot(fields, slot.id);
                    if (ok) setEditingSlot(null);
                  }}
                />
              </li>
            ) : (
              <SlotRow
                key={slot.id}
                slot={slot}
                roster={roster}
                busy={busy}
                onEdit={() => setEditingSlot(slot.id)}
                onDelete={() => void onDeleteSlot(slot.id)}
              />
            )
          )}
          {editingSlot === 'new' && (
            <li>
              <SlotEditor
                slot={null}
                roster={roster}
                busy={busy}
                onCancel={() => setEditingSlot(null)}
                onSave={async (fields) => {
                  const ok = await onSaveSlot(fields);
                  if (ok) setEditingSlot(null);
                }}
              />
            </li>
          )}
        </ul>
      )}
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

const COLOR_LABELS: Record<ScheduleEventColor, string> = {
  gold: 'Gold',
  sage: 'Green',
  red: 'Red',
  blue: 'Blue',
  purple: 'Purple',
  gray: 'Gray',
};

type Kind = 'open' | 'closed' | 'label';
type Repeat = 'none' | 'week' | 'month' | 'year';

/** The add form, or, given `event`, the same form editing that special day in place. */
function EventForm({
  event,
  isAdmin,
  busy,
  onSave,
  onCancel,
}: {
  event?: ScheduleEvent;
  isAdmin: boolean;
  busy: boolean;
  onSave: (fields: Record<string, unknown>) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const r = event?.repeat ?? null;
  const [date, setDate] = useState(event?.date ?? '');
  const [kind, setKind] = useState<Kind>(event?.kind ?? 'closed');
  const [allDay, setAllDay] = useState(event ? event.startsAt === null : true);
  const [startsAt, setStartsAt] = useState(event?.startsAt ?? '18:00');
  const [endsAt, setEndsAt] = useState(event?.endsAt ?? '22:00');
  const [title, setTitle] = useState(event?.title ?? '');
  const [staffNeeded, setStaffNeeded] = useState(
    event?.staffNeeded !== null && event?.staffNeeded !== undefined ? String(event.staffNeeded) : ''
  );
  const [notes, setNotes] = useState(event?.notes ?? '');
  const [color, setColor] = useState<ScheduleEventColor | null>(event?.color ?? null);
  const [repeat, setRepeat] = useState<Repeat>(r?.unit ?? 'none');
  const [every, setEvery] = useState(String(r?.every ?? 1));
  const [daysOfMonth, setDaysOfMonth] = useState(
    (r?.daysOfMonth ?? []).map((d) => (d >= 31 ? 'last' : String(d))).join(', ')
  );
  const [until, setUntil] = useState(r?.until ?? '');
  const [businessDayRule, setBusinessDayRule] = useState<'none' | 'before' | 'after'>(
    r?.businessDayRule ?? 'none'
  );
  const [payMode, setPayMode] = useState<'none' | 'multiplier' | 'rate'>(
    event?.pay?.mode ?? 'none'
  );
  const [payValue, setPayValue] = useState(event?.pay ? String(event.pay.value) : '');

  const timed = kind === 'open' || !allDay;
  const shownColor = color ?? eventColor({ kind, color: null });
  const submit = async () => {
    const days = daysOfMonth
      .split(/[,\s]+/)
      .map((d) => (d.toLowerCase() === 'last' ? 31 : Number(d)))
      .filter((d) => Number.isInteger(d) && d > 0);
    const ok = await onSave({
      date,
      kind,
      title,
      notes: notes.trim() || null,
      startsAt: timed ? startsAt : null,
      endsAt: timed ? endsAt : null,
      staffNeeded: kind === 'open' && staffNeeded !== '' ? Number(staffNeeded) : null,
      color,
      // Only admins send pay; the route keeps the saved pay on anyone else's edit.
      ...(isAdmin
        ? { pay: payMode === 'none' ? null : { mode: payMode, value: Number(payValue) } }
        : {}),
      repeat:
        repeat === 'none'
          ? null
          : {
              unit: repeat,
              every: Number(every) || 1,
              daysOfMonth: repeat === 'month' ? days : [],
              until: until || null,
              businessDayRule,
            },
    });
    if (ok && !event) {
      setTitle('');
      setStaffNeeded('');
      setNotes('');
    }
  };

  return (
    <div
      className={
        event ? 'space-y-2 rounded border border-white/10 bg-white/[0.03] p-3' : 'space-y-2'
      }
    >
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className={microLabelClass}>{repeat === 'none' ? 'Date' : 'Starts'}</span>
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
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            <option value="closed">Closed</option>
            <option value="open">Open (extra hours)</option>
            <option value="label">Label (marks the day)</option>
          </select>
        </label>
        <label className="min-w-40 flex-1">
          <span className={microLabelClass}>What</span>
          <input
            className={`${compactInputClass} w-full`}
            maxLength={120}
            placeholder={
              kind === 'open' ? 'Private event' : kind === 'label' ? 'Payday' : 'Christmas Day'
            }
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
      </div>

      <div className="flex flex-wrap items-end gap-2">
        {kind !== 'open' && (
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
      </div>

      {isAdmin && (
        <div className="flex flex-wrap items-end gap-2">
          <label>
            <span className={microLabelClass}>Pay for hours worked during it</span>
            <select
              className={compactSelectClass}
              value={payMode}
              onChange={(e) => {
                const mode = e.target.value as 'none' | 'multiplier' | 'rate';
                setPayMode(mode);
                setPayValue(mode === 'multiplier' ? '1.5' : '');
              }}
            >
              <option value="none">Normal pay</option>
              <option value="multiplier">Multiplier of each rate</option>
              <option value="rate">Set hourly rate</option>
            </select>
          </label>
          {payMode !== 'none' && (
            <>
              <label>
                <span className={microLabelClass}>
                  {payMode === 'multiplier' ? 'Times their rate' : 'Dollars an hour'}
                </span>
                <input
                  type="number"
                  min={payMode === 'multiplier' ? 1 : 0.01}
                  max={payMode === 'multiplier' ? 5 : 9999.99}
                  step={payMode === 'multiplier' ? 0.05 : 0.25}
                  inputMode="decimal"
                  className={`${compactInputClass} w-24`}
                  placeholder={payMode === 'multiplier' ? '1.5' : '30.00'}
                  value={payValue}
                  onChange={(e) => setPayValue(e.target.value)}
                />
              </label>
              <span className="pb-2 font-mono text-xs text-white/40">
                {payMode === 'rate' ? 'Anyone paid more keeps their own rate. ' : ''}
                {timed ? 'Only hours worked inside its times. ' : 'Every hour worked that day. '}
                Founders on $0 stay at $0. Overtime pays whichever rate is higher.
              </span>
            </>
          )}
        </div>
      )}

      <label className="block">
        <span className={microLabelClass}>Notes (optional)</span>
        <input
          className={`${compactInputClass} w-full`}
          maxLength={500}
          placeholder="Shown on hover on the schedule"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>

      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className={microLabelClass}>Repeats</span>
          <select
            className={compactSelectClass}
            value={repeat}
            onChange={(e) => setRepeat(e.target.value as Repeat)}
          >
            <option value="none">Does not repeat</option>
            <option value="week">Weekly</option>
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </select>
        </label>
        {repeat !== 'none' && (
          <>
            <label>
              <span className={microLabelClass}>Every</span>
              <span className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={12}
                  inputMode="numeric"
                  className={`${compactInputClass} w-16`}
                  value={every}
                  onChange={(e) => setEvery(e.target.value)}
                />
                <span className="font-mono text-xs text-white/60">{repeat}(s)</span>
              </span>
            </label>
            {repeat === 'month' && (
              <label>
                <span className={microLabelClass}>On days (e.g. 15, last)</span>
                <input
                  className={`${compactInputClass} w-32`}
                  placeholder="Start date's day"
                  value={daysOfMonth}
                  onChange={(e) => setDaysOfMonth(e.target.value)}
                />
              </label>
            )}
            <label>
              <span className={microLabelClass}>On a weekend or bank holiday</span>
              <select
                className={compactSelectClass}
                value={businessDayRule}
                onChange={(e) => setBusinessDayRule(e.target.value as 'none' | 'before' | 'after')}
              >
                <option value="none">Keep the day</option>
                <option value="before">Business day before</option>
                <option value="after">Business day after</option>
              </select>
            </label>
            <label>
              <span className={microLabelClass}>Until (optional)</span>
              <input
                type="date"
                className={compactInputClass}
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </label>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className={microLabelClass}>Color</span>
        {SCHEDULE_EVENT_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={shownColor === c}
            onClick={() => setColor(c)}
            className={`rounded px-2 py-1 font-mono text-[10px] uppercase tracking-wide ${
              EVENT_COLOR_CLASSES[c]
            } ${shownColor === c ? 'ring-2 ring-white/60' : 'opacity-60 hover:opacity-100'}`}
          >
            {COLOR_LABELS[c]}
          </button>
        ))}
        <span className="ml-auto flex gap-2">
          {onCancel && (
            <button type="button" className={buttonClass} onClick={onCancel}>
              Cancel
            </button>
          )}
          <button
            type="button"
            className={goldButtonClass}
            disabled={
              busy || !date || !title.trim() || (isAdmin && payMode !== 'none' && payValue === '')
            }
            onClick={() => void submit()}
          >
            {event ? 'Save' : 'Add'}
          </button>
        </span>
      </div>
    </div>
  );
}

function lengthLabel(startsAt: string, endsAt: string): string {
  const minutes = timeToMinutes(endsAt) - timeToMinutes(startsAt);
  if (minutes <= 0) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function slotBounds(slot: ShiftSlot): string | null {
  if (slot.startsOn && slot.endsOn) return `${slot.startsOn} to ${slot.endsOn}`;
  if (slot.startsOn) return `from ${slot.startsOn}`;
  if (slot.endsOn) return `until ${slot.endsOn}`;
  return null;
}

function SlotRow({
  slot,
  roster,
  busy,
  onEdit,
  onDelete,
}: {
  slot: ShiftSlot;
  roster: RosterPerson[];
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const names = slot.regularStaffIds.map(
    (id) => roster.find((p) => p.id === id)?.name ?? 'Former staff'
  );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the Edit button in the row is the keyboard's way in
    <li
      className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[var(--pyre-gold)]/20 bg-[var(--pyre-gold)]/[0.04] px-3 py-2 transition-colors hover:border-[var(--pyre-gold)]/50"
      onClick={() => {
        if (!busy) onEdit();
      }}
    >
      <span className="font-mono text-xs font-bold text-[var(--pyre-creme)]">{slot.label}</span>
      <span className="font-mono text-xs text-white/70">
        {formatClock(slot.startsAt)}–{formatClock(slot.endsAt)}
        <span className="ml-1 text-white/40">({lengthLabel(slot.startsAt, slot.endsAt)})</span>
      </span>
      <span className="font-mono text-xs text-white/60">
        needs {slot.staffNeeded}
        {!slot.needsShiftLead && ', no shift lead needed'}
      </span>
      <span className="font-mono text-xs text-white/60">
        {names.length ? `usually ${names.join(', ')}` : 'no regulars'}
      </span>
      {slotBounds(slot) && (
        <span className="font-mono text-xs text-white/40">({slotBounds(slot)})</span>
      )}
      {slot.notes && <span className="min-w-0 flex-1 text-xs text-white/50">{slot.notes}</span>}
      <span className="ml-auto flex gap-1.5">
        <IconTip label="Edit slot">
          <button
            type="button"
            className={iconButtonClass}
            aria-label={`Edit ${slot.label}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
          >
            <EditIcon />
          </button>
        </IconTip>
        <IconTip label="Remove slot">
          <button
            type="button"
            className={`${iconButtonClass} !text-[var(--pyre-red)]`}
            aria-label={`Remove ${slot.label}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <TrashIcon />
          </button>
        </IconTip>
      </span>
    </li>
  );
}

function SlotEditor({
  slot,
  roster,
  busy,
  onSave,
  onCancel,
}: {
  slot: ShiftSlot | null;
  roster: RosterPerson[];
  busy: boolean;
  onSave: (fields: Record<string, unknown>) => Promise<void>;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState(slot?.label ?? '');
  const [startsAt, setStartsAt] = useState(slot?.startsAt ?? '14:30');
  const [endsAt, setEndsAt] = useState(slot?.endsAt ?? '20:30');
  const [staffNeeded, setStaffNeeded] = useState(String(slot?.staffNeeded ?? 2));
  const [needsShiftLead, setNeedsShiftLead] = useState(slot?.needsShiftLead ?? true);
  const [regulars, setRegulars] = useState<string[]>(slot?.regularStaffIds ?? []);
  const [notes, setNotes] = useState(slot?.notes ?? '');
  const [startsOn, setStartsOn] = useState(slot?.startsOn ?? '');
  const [endsOn, setEndsOn] = useState(slot?.endsOn ?? '');

  const toggle = (id: string) =>
    setRegulars((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const length = lengthLabel(startsAt, endsAt);

  return (
    <div className="space-y-2 rounded border border-white/10 bg-white/[0.03] p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className={microLabelClass}>Shift name</span>
          <input
            className={`${compactInputClass} w-36`}
            maxLength={40}
            placeholder="Morning"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
      </div>
      {/* The length sits in a fixed-width box so From and Until hold still as it changes. */}
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className={microLabelClass}>Starts</span>
          <input
            type="time"
            className={compactInputClass}
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
          />
        </label>
        <label>
          <span className={microLabelClass}>Ends</span>
          <input
            type="time"
            className={compactInputClass}
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
          />
        </label>
        <span className="w-40 shrink-0 whitespace-nowrap pb-2 font-mono text-xs text-white/50">
          {length || 'ends before it starts'}
        </span>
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
      </div>
      <label className="block">
        <span className={microLabelClass}>People needed</span>
        <input
          type="number"
          min={0}
          max={20}
          inputMode="numeric"
          className={`${compactInputClass} w-20`}
          value={staffNeeded}
          onChange={(e) => setStaffNeeded(e.target.value)}
        />
      </label>
      <label className="flex w-fit cursor-pointer items-center gap-2 font-mono text-xs text-white/70">
        <input
          type="checkbox"
          className="h-4 w-4 accent-[var(--pyre-gold)]"
          checked={needsShiftLead}
          onChange={(e) => setNeedsShiftLead(e.target.checked)}
        />
        Needs a shift lead
      </label>
      <div>
        <span className={microLabelClass}>Usually worked by</span>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {roster.map((person) => {
            const on = regulars.includes(person.id);
            return (
              <button
                key={person.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(person.id)}
                className={`rounded border px-2 py-1 font-mono text-xs transition-colors ${
                  on
                    ? 'border-[var(--pyre-gold)] bg-[var(--pyre-gold)]/15 text-[var(--pyre-gold)]'
                    : 'border-white/10 bg-white/5 text-white/60 hover:border-white/30 hover:text-white'
                }`}
              >
                {person.name}
              </button>
            );
          })}
        </div>
      </div>
      <label className="block">
        <span className={microLabelClass}>Notes (optional)</span>
        <input
          className={`${compactInputClass} w-full`}
          maxLength={500}
          placeholder="Opening crew: sauna on by 7, plunge check"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <div className="flex justify-end gap-2">
        <IconTip label="Close without saving">
          <button
            type="button"
            className={iconButtonClass}
            aria-label="Close without saving"
            onClick={onCancel}
          >
            <CloseIcon />
          </button>
        </IconTip>
        <IconTip label="Save slot">
          <button
            type="button"
            className={`${iconButtonClass} !text-[var(--pyre-sage)]`}
            aria-label="Save slot"
            disabled={busy || !label.trim() || !length}
            onClick={() =>
              void onSave({
                label: label.trim(),
                startsAt,
                endsAt,
                staffNeeded: Number(staffNeeded),
                needsShiftLead,
                regularStaffIds: regulars,
                notes: notes.trim() || null,
                startsOn: startsOn || null,
                endsOn: endsOn || null,
              })
            }
          >
            <CheckIcon />
          </button>
        </IconTip>
      </div>
    </div>
  );
}
