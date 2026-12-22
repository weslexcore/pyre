// The Availability tab: shift preferences (ScheduleShiftPrefs — own row, or
// everyone's on the manage side) above time-off management (the sheet's
// "Blackouts"): recurring weekly rules and trip date-ranges, both optionally
// time-bounded. Entries auto-approve; the panel at the top surfaces any that
// collide with existing assignments over the coming weeks so the admin can
// re-staff.

import {
  addDays,
  DOW_LABELS,
  findAssignmentConflicts,
  type TimeOffKind,
} from '@pyre/schedule-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass, inputClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { optimistic, rowKey, settleRow, tempId } from '@/lib/client/optimistic';
import type { ShiftAssignmentRow, ShiftRow, StaffRow, TimeOffRow } from '@/lib/db';
import { shortNameOf } from '@/lib/staff/name';
import { EmergencyChip, EmergencyToggle } from './EmergencyChip';
import { PersonFilter, staffAsPeople } from './PersonFilter';
import { ScheduleShiftPrefs } from './ScheduleShiftPrefs';
import { StaffAvatar } from './StaffAvatar';

interface BoardData {
  staff: StaffRow[];
  shifts: Array<ShiftRow & { assignments: ShiftAssignmentRow[] }>;
  timeOff: TimeOffRow[];
  /** Manage side (schedule:manage / admin) — false = self-service only. */
  canManage?: boolean;
  selfStaffId?: string | null;
}

const pillClass = (active: boolean) =>
  `px-2.5 py-1.5 rounded text-xs font-mono uppercase tracking-wide border transition-colors ${
    active
      ? 'border-[var(--pyre-red)] bg-[var(--pyre-red)]/15 text-[var(--pyre-creme)]'
      : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30 hover:text-white'
  }`;

const todayLocal = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
};

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : '');

function describeEntry(entry: TimeOffRow): string {
  const time =
    entry.starts_at && entry.ends_at ? ` ${hhmm(entry.starts_at)}–${hhmm(entry.ends_at)}` : '';
  if (entry.kind === 'range') {
    const days =
      entry.start_date === entry.end_date
        ? entry.start_date
        : `${entry.start_date} → ${entry.end_date}`;
    return `${days}${time}`;
  }
  const days = entry.days_of_week.map((d) => DOW_LABELS[d]).join('/');
  const bounds =
    entry.start_date || entry.end_date
      ? ` (${entry.start_date ?? '…'} → ${entry.end_date ?? '…'})`
      : '';
  return `Every ${days}${time}${bounds}`;
}

export function ScheduleTimeOff() {
  const [actionError, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPast, setShowPast] = useState(false);
  // Manage-side people filter: whose entries to list (empty = everyone).
  const [staffFilter, setStaffFilter] = useState<ReadonlySet<string>>(new Set());

  // Form state — doubles as the edit form when editingId is set.
  const [editingId, setEditingId] = useState<string | null>(null);
  const formRef = useRef<HTMLElement>(null);
  const [staffId, setStaffId] = useState('');
  const [kind, setKind] = useState<TimeOffKind>('range');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [days, setDays] = useState<number[]>([]);
  const [allDay, setAllDay] = useState(true);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [note, setNote] = useState('');
  const [emergency, setEmergency] = useState(false);

  // Conflicts are checked over today → +6 weeks of shifts.
  const rangeStart = useMemo(todayLocal, []);
  const rangeEnd = useMemo(() => addDays(rangeStart, 42), [rangeStart]);

  // The same payload the Calendar and Timesheet tabs cache, so coming here
  // from either often paints without a request; a revisit always does.
  const {
    data,
    error: loadError,
    loading,
    reload,
    setData,
  } = useCachedJson<BoardData>(`/api/admin/schedule-board?start=${rangeStart}&end=${rangeEnd}`);
  const error = actionError ?? loadError;

  const canManage = data?.canManage ?? false;
  const selfId = data?.selfStaffId ?? null;

  // Employees only ever file time off for themselves — pin the person field.
  useEffect(() => {
    if (data && !canManage) setStaffId(selfId ?? '');
  }, [data, canManage, selfId]);

  const canTouch = useCallback(
    (entry: TimeOffRow) => canManage || (!!selfId && entry.staff_id === selfId),
    [canManage, selfId]
  );

  const staffById = useMemo(() => new Map((data?.staff ?? []).map((s) => [s.id, s])), [data]);

  const conflicts = useMemo(() => {
    if (!data) return [];
    const assignments = data.shifts
      .filter((s) => s.status === 'active')
      .flatMap((shift) =>
        shift.assignments.map((assignment) => ({ assignment, shiftDate: shift.shift_date }))
      );
    return findAssignmentConflicts(assignments, data.timeOff);
  }, [data]);

  const { recurring, upcoming, past } = useMemo(() => {
    let entries = data?.timeOff ?? [];
    if (staffFilter.size > 0) entries = entries.filter((e) => staffFilter.has(e.staff_id));
    const today = todayLocal();
    // The rows arrive in insertion order — sort by date so the lists read as a
    // timeline: soonest first for upcoming, most recent first for past.
    const nameOf = (e: TimeOffRow) => shortNameOf(staffById.get(e.staff_id)) ?? '';
    const byDate = (a: TimeOffRow, b: TimeOffRow) =>
      (a.start_date ?? '').localeCompare(b.start_date ?? '') ||
      (a.end_date ?? '').localeCompare(b.end_date ?? '') ||
      nameOf(a).localeCompare(nameOf(b));
    const ranges = entries.filter((e) => e.kind === 'range');
    return {
      recurring: entries.filter((e) => e.kind === 'recurring'),
      upcoming: ranges.filter((e) => (e.end_date ?? '') >= today).sort(byDate),
      past: ranges.filter((e) => (e.end_date ?? '') < today).sort((a, b) => byDate(b, a)),
    };
  }, [data, staffFilter, staffById]);

  const resetForm = () => {
    setEditingId(null);
    setStartDate('');
    setEndDate('');
    setDays([]);
    setAllDay(true);
    setStartsAt('');
    setEndsAt('');
    setNote('');
    setEmergency(false);
  };

  const startEditing = (entry: TimeOffRow) => {
    setEditingId(entry.id);
    setStaffId(entry.staff_id);
    setKind(entry.kind);
    setStartDate(entry.start_date ?? '');
    setEndDate(entry.end_date ?? '');
    setDays([...entry.days_of_week]);
    setAllDay(!entry.starts_at && !entry.ends_at);
    setStartsAt(hhmm(entry.starts_at));
    setEndsAt(hhmm(entry.ends_at));
    setNote(entry.note ?? '');
    setEmergency(entry.is_emergency);
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // Other tabs' entries for the same payload (Calendar, Timesheet, the
  // board) are keyed by other ranges: they have to go when time off
  // changes, while this tab's own entry is updated in place.
  const dropOtherRanges = () => {
    invalidateJson('/api/admin/schedule-board?');
    // The prefix covers this tab's entry too — write it straight back.
    setData((prev) => prev);
  };

  // The entry lands in the list the moment Add (or Save changes) is pressed,
  // with the form cleared behind it; the server's row replaces the pending
  // one, and a refusal takes it back out and shows why.
  const submit = async () => {
    if (!staffId) {
      setError('Pick a person');
      return;
    }
    setSubmitting(true);
    setError(null);
    const id = editingId;
    const body = {
      ...(id ? { id } : {}),
      staffId,
      kind,
      // Only one date filled = a single-day entry; mirror it to the other.
      startDate: startDate || endDate || null,
      endDate: endDate || startDate || null,
      daysOfWeek: kind === 'recurring' ? days : [],
      startsAt: allDay ? null : startsAt || null,
      endsAt: allDay ? null : endsAt || null,
      note: note.trim() || null,
      emergency,
    };
    const pendingId = id ?? tempId();
    const now = new Date().toISOString();
    const pending = (prev: TimeOffRow | null): TimeOffRow => ({
      id: pendingId,
      staff_id: body.staffId,
      kind: body.kind,
      start_date: body.startDate,
      end_date: body.endDate,
      days_of_week: body.daysOfWeek,
      starts_at: body.startsAt,
      ends_at: body.endsAt,
      note: body.note,
      is_emergency: body.emergency,
      created_by: prev?.created_by ?? (canManage ? 'admin' : 'staff'),
      created_at: prev?.created_at ?? now,
      updated_at: now,
    });
    resetForm();
    const result = await optimistic(
      setData,
      (prev) => {
        if (!prev) return prev;
        const timeOff = id
          ? prev.timeOff.map((e) => (e.id === id ? pending(e) : e))
          : [...prev.timeOff, pending(null)];
        return { ...prev, timeOff };
      },
      () =>
        sendJson<{ entry: TimeOffRow }>(
          '/api/admin/schedule-time-off',
          id ? 'PATCH' : 'POST',
          body
        ),
      {
        reconcile: (prev, { entry }) =>
          prev ? { ...prev, timeOff: settleRow(prev.timeOff, pendingId, entry) } : prev,
        onError: setError,
      }
    );
    setSubmitting(false);
    if (result) dropOtherRanges();
  };

  const remove = async (id: string) => {
    if (id === editingId) resetForm();
    const result = await optimistic(
      setData,
      (prev) => (prev ? { ...prev, timeOff: prev.timeOff.filter((e) => e.id !== id) } : prev),
      () => sendJson(`/api/admin/schedule-time-off?id=${id}`, 'DELETE'),
      { onError: setError }
    );
    if (result) dropOtherRanges();
  };

  const entryRow = (entry: TimeOffRow) => (
    <li
      key={rowKey(entry.id)}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-3 py-2 ${
        entry.id === editingId
          ? 'bg-[var(--pyre-red)]/10 outline outline-1 outline-[var(--pyre-red)]/40'
          : 'bg-white/5'
      }`}
    >
      <span className="flex items-center gap-2 font-medium">
        <StaffAvatar
          email={staffById.get(entry.staff_id)?.email}
          staff={staffById.get(entry.staff_id)}
          name={shortNameOf(staffById.get(entry.staff_id))}
        />
        {shortNameOf(staffById.get(entry.staff_id)) ?? '?'}
      </span>
      <span className="font-mono text-xs text-white/60">{describeEntry(entry)}</span>
      <EmergencyChip emergency={entry.is_emergency} />
      {entry.note && <span className="font-mono text-xs text-white/40">{entry.note}</span>}
      {canTouch(entry) && (
        <span className="ml-auto flex gap-3">
          <button
            type="button"
            className="font-mono text-xs text-white/50 underline hover:text-white"
            onClick={() => startEditing(entry)}
          >
            edit
          </button>
          <button
            type="button"
            className="font-mono text-xs text-white/50 underline hover:text-[var(--pyre-red)]"
            onClick={() => void remove(entry.id)}
          >
            remove
          </button>
        </span>
      )}
    </li>
  );

  if (loading) return <p className="font-mono text-sm text-white/40">Loading…</p>;

  return (
    <div className="space-y-6">
      {error && <ErrorBanner mono>{error}</ErrorBanner>}

      {canManage && conflicts.length > 0 && (
        <section className="rounded-lg border border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/5 p-3">
          <h2 className="mb-2 font-mono text-xs font-bold uppercase tracking-wide text-[var(--pyre-red)]">
            ⚠ Assignments that overlap time off (next 6 weeks)
          </h2>
          <ul className="space-y-1 text-sm">
            {conflicts.map((c) => (
              <li key={c.assignment.id} className="font-mono text-xs text-white/70">
                {c.shiftDate} — {shortNameOf(staffById.get(c.assignment.staff_id)) ?? '?'}{' '}
                {hhmm(c.assignment.starts_at)}–{hhmm(c.assignment.ends_at)} (
                {c.conflicts.map((b) => b.note || 'time off').join('; ')})
              </li>
            ))}
          </ul>
          <p className="mt-2 font-mono text-[10px] text-white/40">
            Fix on the{' '}
            <a className="underline" href="/admin/schedule">
              schedule board
            </a>{' '}
            — nothing is unassigned automatically.
          </p>
        </section>
      )}

      {!canManage && !selfId && (
        <p className="rounded border border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 px-3 py-2 font-mono text-xs text-[var(--pyre-gold)]">
          Your login isn't linked to a roster entry yet, so you can't set shift preferences or add
          time off — ask an admin to set your Momence email on the roster.
        </p>
      )}

      {data && (
        <ScheduleShiftPrefs
          staff={data.staff}
          canManage={canManage}
          selfId={selfId}
          onSaved={() => void reload()}
        />
      )}

      {(canManage || selfId) && (
        <section
          ref={formRef}
          className={`space-y-2 rounded-lg border p-3 ${
            editingId
              ? 'border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/5'
              : 'border-white/10 bg-white/[0.03]'
          }`}
        >
          <h2 className="font-mono text-xs font-bold uppercase tracking-wide text-white/50">
            {editingId
              ? `Edit time off — ${shortNameOf(staffById.get(staffId)) ?? ''}`
              : canManage
                ? 'Add time off'
                : `Add your time off — ${shortNameOf(staffById.get(selfId ?? '')) ?? 'you'}`}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <select
                className={inputClass}
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
                aria-label="Person"
              >
                <option value="">Person…</option>
                {(data?.staff ?? [])
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {shortNameOf(s)}
                    </option>
                  ))}
              </select>
            )}
            <button
              type="button"
              className={pillClass(kind === 'range')}
              onClick={() => setKind('range')}
            >
              Dates
            </button>
            <button
              type="button"
              className={pillClass(kind === 'recurring')}
              onClick={() => setKind('recurring')}
            >
              Weekly
            </button>
          </div>

          {kind === 'recurring' && (
            <div className="flex flex-wrap gap-1.5">
              {DOW_LABELS.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  className={pillClass(days.includes(i))}
                  onClick={() =>
                    setDays(days.includes(i) ? days.filter((d) => d !== i) : [...days, i].sort())
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {/* The range stays on one line even when the row wraps. */}
            <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
              <input
                type="date"
                className={`${inputClass} min-w-0 flex-1`}
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                aria-label={kind === 'range' ? 'First day' : 'Starting (optional)'}
              />
              <span className="shrink-0 font-mono text-xs uppercase tracking-wide text-white/40">
                to
              </span>
              <input
                type="date"
                className={`${inputClass} min-w-0 flex-1`}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                aria-label={kind === 'range' ? 'Last day (blank = single day)' : 'Until (optional)'}
              />
            </div>
            {kind === 'recurring' && (
              <span className="font-mono text-[10px] text-white/40">dates optional</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-2 font-mono text-xs text-white/70">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--pyre-red)]"
                checked={allDay}
                onChange={(e) => {
                  setAllDay(e.target.checked);
                  if (e.target.checked) {
                    setStartsAt('');
                    setEndsAt('');
                  }
                }}
              />
              All day
            </label>
            {!allDay && (
              <div className="flex min-w-0 items-center gap-2">
                <input
                  type="time"
                  step={1800}
                  className={`${inputClass} min-w-0`}
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                  aria-label="From time"
                />
                <span className="shrink-0 font-mono text-xs uppercase tracking-wide text-white/40">
                  to
                </span>
                <input
                  type="time"
                  step={1800}
                  className={`${inputClass} min-w-0`}
                  value={endsAt}
                  onChange={(e) => setEndsAt(e.target.value)}
                  aria-label="To time"
                />
              </div>
            )}
          </div>

          <EmergencyToggle checked={emergency} onChange={setEmergency} />

          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${inputClass} flex-1`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note (trip, class, …)"
              aria-label="Note"
            />
            <button
              type="button"
              className={buttonClass}
              onClick={() => void submit()}
              disabled={submitting}
            >
              {editingId ? 'Save changes' : 'Add'}
            </button>
            {editingId && (
              <button type="button" className={buttonClass} onClick={resetForm}>
                Cancel edit
              </button>
            )}
          </div>
        </section>
      )}

      {canManage && (
        <div className="flex items-center gap-2">
          <PersonFilter
            people={staffAsPeople(data?.staff ?? [], data?.selfStaffId)}
            selected={staffFilter}
            onChange={setStaffFilter}
          />
        </div>
      )}

      <section>
        <h2 className="mb-2 font-mono text-xs font-bold uppercase tracking-wide text-white/50">
          Recurring
        </h2>
        {recurring.length === 0 ? (
          <p className="font-mono text-xs text-white/30">None</p>
        ) : (
          <ul className="space-y-1.5">{recurring.map(entryRow)}</ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-mono text-xs font-bold uppercase tracking-wide text-white/50">
          Upcoming
        </h2>
        {upcoming.length === 0 ? (
          <p className="font-mono text-xs text-white/30">None</p>
        ) : (
          <ul className="space-y-1.5">{upcoming.map(entryRow)}</ul>
        )}
      </section>

      <section>
        <button type="button" className={buttonClass} onClick={() => setShowPast(!showPast)}>
          {showPast ? 'Hide past' : `Past (${past.length})`}
        </button>
        {showPast && <ul className="mt-2 space-y-1.5">{past.map(entryRow)}</ul>}
      </section>
    </div>
  );
}
