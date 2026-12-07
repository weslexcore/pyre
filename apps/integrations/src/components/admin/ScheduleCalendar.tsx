// Month calendar: the whole month as a Monday-start grid, shifts as
// coverage-colored blocks in each day cell (label, window, who's on) and time
// off as per-person colored markers along the cell bottom — so the month's
// shape and everyone's availability read at a glance. Days the viewer works
// are tinted gold, with their own name first in the block, and paydays carry
// a label by the date. Off-shift duties (fill the carboys Monday) sit under
// the shifts as sage lines: who has each, or "open" when nobody does yet.
// Read-only; editing happens on the Schedule tab.

import {
  addDays,
  busyIntervalsFor,
  DEFAULT_DUTY_CATALOG,
  type DutyAssignmentRow,
  type DutyDef,
  firstTentativeDate,
  formatCompactTime,
  formatShiftNotes,
  isTentativeShift,
  minutesToTime,
  missingShiftLead,
  offShiftOccurrences,
  type ScheduleEvent,
  weekStartOf,
} from '@pyre/schedule-core';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass } from '@/components/admin/ui';
import { useCachedJson } from '@/lib/client/cachedJson';
import type { ShiftAssignmentRow, ShiftRow, StaffRow, TimeOffRow } from '@/lib/db';
import { readMyShiftsPref, writeMyShiftsPref } from './myShiftsPref';
import { dayEventLabel, eventsOn, partClosuresOn, ScheduleDayEvents } from './ScheduleDayEvents';
import { StaffMultiSelect } from './StaffMultiSelect';
import { filterChipClass, toolbarCaptionClass } from './scheduleUi';

interface BoardShift extends ShiftRow {
  assignments: ShiftAssignmentRow[];
}

interface BoardData {
  staff: StaffRow[];
  shifts: BoardShift[];
  timeOff: TimeOffRow[];
  /** Manage side — shows the people filter (employees only get their own
   * time off back from the API anyway). */
  canManage?: boolean;
  selfStaffId?: string | null;
  /** Paydays in the fetched range, per the admin's pay schedule. */
  paydays?: string[];
  /** One-off open days and closures in range (the Opening Hours tab). */
  scheduleEvents?: ScheduleEvent[];
  /** Who does each off-shift duty on the days in range (live rows only). */
  dutyAssignments?: DutyAssignmentRow[];
  /** Admin schedule settings — only the commitment horizon is read here. */
  settings?: { confirmedHorizonDays: number };
}

// Distinct per-person hues for the time-off markers, assigned by roster order.
const PERSON_COLORS = [
  '#e0685c',
  '#5c9de0',
  '#e0b55c',
  '#7fc98a',
  '#b58ce0',
  '#5cc9c0',
  '#e08cb5',
  '#a8b55c',
];

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const todayLocal = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
};

/** First day of the month containing a YYYY-MM-DD date. */
const monthStartOf = (date: string): string => `${date.slice(0, 7)}-01`;

const addMonths = (monthStart: string, delta: number): string => {
  const [y, m] = monthStart.split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, '0')}-01`;
};

/** Last day of the month, as YYYY-MM-DD. */
const monthEndOf = (monthStart: string): string => addDays(addMonths(monthStart, 1), -1);

const formatMonth = (monthStart: string): string => {
  const [y, m] = monthStart.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
};

type CoverageTone = 'empty' | 'under' | 'covered' | 'cancelled';

const coverageTone = (shift: BoardShift): CoverageTone => {
  if (shift.status === 'cancelled') return 'cancelled';
  if (shift.assignments.length === 0 && shift.staff_needed > 0) return 'empty';
  if (shift.assignments.length < shift.staff_needed) return 'under';
  return 'covered';
};

/** The viewer's own assignment reads first in a shift's name list. */
const selfFirst = <T extends { staff_id: string }>(
  rows: readonly T[],
  selfId: string | null
): T[] =>
  selfId
    ? [...rows].sort((a, b) => Number(b.staff_id === selfId) - Number(a.staff_id === selfId))
    : [...rows];

const toneBlock: Record<CoverageTone, string> = {
  empty: 'border-[var(--pyre-red)]/70 bg-[var(--pyre-red)]/15',
  under: 'border-[var(--pyre-gold)]/70 bg-[var(--pyre-gold)]/15',
  covered: 'border-[var(--pyre-sage)]/60 bg-[var(--pyre-sage)]/15',
  cancelled: 'border-white/15 bg-white/5 opacity-50',
};

export function ScheduleCalendar() {
  // The month in view lives in the URL (?month=YYYY-MM) so a refresh keeps it.
  const [monthStart, setMonthStart] = useState(() => {
    if (typeof window !== 'undefined') {
      const month = new URLSearchParams(window.location.search).get('month');
      if (month && /^\d{4}-\d{2}$/.test(month)) return `${month}-01`;
    }
    return monthStartOf(todayLocal());
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('month') === monthStart.slice(0, 7)) return;
    params.set('month', monthStart.slice(0, 7));
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}?${params}${window.location.hash}`
    );
  }, [monthStart]);
  // "My shifts": only show shift blocks the viewer is assigned to.
  const [mineOnly, setMineOnly] = useState(readMyShiftsPref);
  // Days already behind us are noise on a forward-looking calendar, so their
  // shift blocks hide until asked for. Deliberately not persisted — every
  // visit starts upcoming-only.
  const [showPast, setShowPast] = useState(false);
  // Manage-side people filter: whose shifts and time off to show (empty =
  // everyone).
  const [staffFilter, setStaffFilter] = useState<ReadonlySet<string>>(new Set());

  // The visible grid runs from the Monday on/before the 1st through the
  // Sunday on/after the month's last day.
  const gridStart = useMemo(() => weekStartOf(monthStart), [monthStart]);
  const gridEnd = useMemo(() => addDays(weekStartOf(monthEndOf(monthStart)), 6), [monthStart]);

  // Each month grid is its own cache entry, so paging back to a month you
  // already opened repaints immediately and revalidates behind you.
  const { data, error, loading, refreshing } = useCachedJson<BoardData>(
    `/api/admin/schedule-board?start=${gridStart}&end=${gridEnd}`
  );

  const weeks = useMemo(() => {
    const result: string[][] = [];
    for (let day = gridStart; day <= gridEnd; day = addDays(day, 7)) {
      result.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)));
    }
    return result;
  }, [gridStart, gridEnd]);

  const staffById = useMemo(() => new Map((data?.staff ?? []).map((s) => [s.id, s])), [data]);

  const personColor = useMemo(() => {
    const map = new Map<string, string>();
    (data?.staff ?? []).forEach((s, i) => {
      map.set(s.id, PERSON_COLORS[i % PERSON_COLORS.length]);
    });
    return map;
  }, [data]);

  const shiftsByDate = useMemo(() => {
    const map = new Map<string, BoardShift[]>();
    for (const shift of data?.shifts ?? []) {
      const list = map.get(shift.shift_date) ?? [];
      list.push(shift);
      map.set(shift.shift_date, list);
    }
    return map;
  }, [data]);

  const selfId = data?.selfStaffId ?? null;
  const paydays = useMemo(() => new Set(data?.paydays ?? []), [data]);

  // Off-shift duty days in the grid, each with whoever has it (null = open).
  const { data: dutyData } = useCachedJson<{ duties: DutyDef[] }>('/api/admin/shift-duties');
  const dutiesByDate = useMemo(() => {
    const catalog = dutyData?.duties ?? DEFAULT_DUTY_CATALOG;
    const rows = data?.dutyAssignments ?? [];
    const map = new Map<string, Array<{ key: string; label: string; staffId: string | null }>>();
    const add = (date: string, entry: { key: string; label: string; staffId: string | null }) =>
      map.set(date, [...(map.get(date) ?? []), entry]);
    for (const o of offShiftOccurrences(catalog, gridStart, gridEnd)) {
      const row = rows.find((r) => r.duty_key === o.duty.key && r.duty_date === o.date);
      add(o.date, { key: o.duty.key, label: o.duty.label, staffId: row?.staff_id ?? null });
    }
    // Days handed out that the list no longer has (retired, days changed).
    for (const r of rows) {
      if (!map.get(r.duty_date)?.some((e) => e.key === r.duty_key)) {
        const label = catalog.find((d) => d.key === r.duty_key)?.label ?? r.duty_key;
        add(r.duty_date, { key: r.duty_key, label, staffId: r.staff_id });
      }
    }
    return map;
  }, [dutyData, data, gridStart, gridEnd]);

  // Shifts the viewer is on — those blocks get the gold ring (the shift, not
  // its whole day cell: a day can hold slots they aren't working).
  const selfShiftIds = useMemo(() => {
    const ids = new Set<string>();
    if (!selfId) return ids;
    for (const shift of data?.shifts ?? []) {
      if (shift.status === 'cancelled') continue;
      if (shift.assignments.some((a) => a.staff_id === selfId)) ids.add(shift.id);
    }
    return ids;
  }, [data, selfId]);

  // Per-day time-off markers: every active person with any busy interval.
  const timeOffByDate = useMemo(() => {
    const map = new Map<string, Array<{ staff: StaffRow; color: string; detail: string }>>();
    if (!data) return map;
    const activeStaff = data.staff.filter((s) => s.active);
    for (const week of weeks) {
      for (const date of week) {
        const markers: Array<{ staff: StaffRow; color: string; detail: string }> = [];
        for (const person of activeStaff) {
          const intervals = busyIntervalsFor(data.timeOff, person.id, date);
          if (intervals.length === 0) continue;
          const detail = intervals
            .map((b) => {
              const when = b.wholeDay
                ? 'all day'
                : `${minutesToTime(b.startMin)}–${minutesToTime(b.endMin)}`;
              return b.note ? `${when}: ${b.note}` : when;
            })
            .join('; ');
          markers.push({
            staff: person,
            color: personColor.get(person.id) ?? PERSON_COLORS[0],
            detail,
          });
        }
        if (markers.length > 0) map.set(date, markers);
      }
    }
    return map;
  }, [data, weeks, personColor]);

  if (loading) {
    return <p className="font-mono text-sm text-white/40">Loading calendar…</p>;
  }

  const today = todayLocal();
  // A month wholly behind us has nothing upcoming — hiding its shifts would
  // blank the grid, so history months always show everything (no toggle).
  const monthIsPast = monthStart < monthStartOf(today);
  // The commitment boundary (schedule-core): every Monday locks the admin's
  // confirmed-horizon setting worth of days (two weeks by default). Shift
  // blocks on later dates render dashed, and the banner explains it when the
  // grid reaches past the boundary.
  const horizonDays = data?.settings?.confirmedHorizonDays;
  const firstTentative = firstTentativeDate(today, horizonDays);
  const formatShortDate = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {/* Two toolbar rows: month navigation changes what you're looking at
            (square pills); the row below narrows it (round gold filter chips). */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={buttonClass}
            onClick={() => setMonthStart(addMonths(monthStart, -1))}
          >
            ‹ Prev
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => setMonthStart(monthStartOf(todayLocal()))}
          >
            This month
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => setMonthStart(addMonths(monthStart, 1))}
          >
            Next ›
          </button>
          <span className="font-mono text-xl font-bold text-white/80">
            {formatMonth(monthStart)}
          </span>
          {refreshing && <span className="font-mono text-xs text-white/40">Loading…</span>}
        </div>

        {(selfId || !monthIsPast || data?.canManage) && (
          <div className="flex flex-wrap items-center gap-2">
            <span className={toolbarCaptionClass}>Filter</span>
            {selfId && (
              <button
                type="button"
                className={filterChipClass(mineOnly)}
                aria-pressed={mineOnly}
                title="Only show shifts you're assigned to"
                onClick={() =>
                  setMineOnly((v) => {
                    writeMyShiftsPref(!v);
                    return !v;
                  })
                }
              >
                My shifts
              </button>
            )}
            {!monthIsPast && (
              <button
                type="button"
                className={filterChipClass(showPast)}
                aria-pressed={showPast}
                title="Show shifts earlier in the month"
                onClick={() => setShowPast((v) => !v)}
              >
                Past shifts
              </button>
            )}
            {data?.canManage && (
              <StaffMultiSelect
                staff={data?.staff ?? []}
                selected={staffFilter}
                onChange={setStaffFilter}
              />
            )}
          </div>
        )}
      </div>

      {error && <ErrorBanner mono>{error}</ErrorBanner>}

      {gridEnd >= firstTentative && (
        <p className="rounded border border-white/10 bg-white/5 px-3 py-2 font-mono text-xs text-white/60">
          Set in stone through{' '}
          <span className="font-bold text-[var(--pyre-creme)]">
            {formatShortDate(addDays(firstTentative, -1))}
          </span>{' '}
          ·{' '}
          <span className="font-bold text-[var(--pyre-red)]">
            {formatShortDate(firstTentative)}
          </span>{' '}
          onward is <span className="font-bold text-[var(--pyre-red)]">tentative</span> — dashed
          shifts are a working plan and can still change until the week locks, but keep requesting
          shifts and logging time off out there. A solid block out there was confirmed by hand on
          the Schedule tab.
        </p>
      )}

      <div className="overflow-x-auto">
        <div className="min-w-[860px]">
          <div className="grid grid-cols-7">
            {WEEKDAY_HEADERS.map((label) => (
              <div
                key={label}
                className="border-b border-white/10 px-2 py-1.5 font-mono text-xs font-bold uppercase tracking-wide text-white/50"
              >
                {label}
              </div>
            ))}
          </div>

          {weeks.map((week) => (
            <div key={week[0]} className="grid grid-cols-7">
              {week.map((date) => {
                const inMonth = date.slice(0, 7) === monthStart.slice(0, 7);
                let shifts = shiftsByDate.get(date) ?? [];
                if (!showPast && !monthIsPast && date < today) shifts = [];
                if (mineOnly && selfId) {
                  shifts = shifts.filter((s) => s.assignments.some((a) => a.staff_id === selfId));
                }
                if (staffFilter.size > 0) {
                  shifts = shifts.filter((s) =>
                    s.assignments.some((a) => staffFilter.has(a.staff_id))
                  );
                }
                let duties = dutiesByDate.get(date) ?? [];
                if (!showPast && !monthIsPast && date < today) duties = [];
                if (mineOnly && selfId) duties = duties.filter((d) => d.staffId === selfId);
                if (staffFilter.size > 0) {
                  duties = duties.filter((d) => d.staffId && staffFilter.has(d.staffId));
                }
                const markers = (timeOffByDate.get(date) ?? []).filter(
                  (m) => staffFilter.size === 0 || staffFilter.has(m.staff.id)
                );
                const cellTone = inMonth ? '' : 'bg-white/[0.02]';
                return (
                  <div
                    key={date}
                    className={`min-h-[110px] border-b border-l border-white/10 p-1.5 last:border-r ${cellTone} ${
                      inMonth ? '' : 'opacity-40'
                    }`}
                  >
                    <div
                      className={`mb-1 flex items-center justify-end gap-1 font-mono text-[11px] ${
                        date === today ? 'font-bold text-[var(--pyre-red)]' : 'text-white/40'
                      }`}
                    >
                      {(paydays.has(date) || eventsOn(data?.scheduleEvents, date).length > 0) && (
                        <span className="mr-auto flex flex-wrap gap-0.5">
                          {paydays.has(date) && (
                            <span className="rounded-sm bg-[var(--pyre-sage)]/15 px-1 text-[9px] font-bold uppercase tracking-wide text-[var(--pyre-sage)]">
                              Payday
                            </span>
                          )}
                          <ScheduleDayEvents
                            events={eventsOn(data?.scheduleEvents, date)}
                            compact
                          />
                        </span>
                      )}
                      {date >= firstTentative &&
                        (shifts.length === 0 ||
                          shifts.some((s) => isTentativeShift(s, today, horizonDays))) && (
                          <span
                            className="mr-0.5 text-[var(--pyre-red)]"
                            title="This week hasn't locked yet — tentative"
                          >
                            ≈
                          </span>
                        )}
                      {Number(date.slice(8))}
                    </div>

                    {/* Flex order puts a part-day closure between the shifts around it. */}
                    <div className="flex flex-col gap-1">
                      {shifts.map((shift, index) => {
                        const assigned = selfFirst(shift.assignments, selfId);
                        const names = assigned
                          .map((a) => staffById.get(a.staff_id)?.display_name ?? '?')
                          .join(', ');
                        const notes = formatShiftNotes(shift);
                        const noLead =
                          shift.status === 'active' &&
                          missingShiftLead(shift.assignments, staffById);
                        const tentative = isTentativeShift(shift, today, horizonDays);
                        const selfWorks = selfShiftIds.has(shift.id);
                        return (
                          <a
                            key={shift.id}
                            style={{ order: index * 2 + 1 }}
                            href={`/admin/schedule?view=month&date=${date}&shift=${shift.id}`}
                            title={`${shift.label} ${formatCompactTime(shift.starts_at)}–${formatCompactTime(shift.ends_at)} · ${shift.assignments.length}/${shift.staff_needed}${names ? ` · ${names}` : ''}${noLead ? ' · ⚠ no shift lead' : ''}${notes ? ` · ${notes}` : ''}${tentative ? ' · tentative — may change' : ''}`}
                            className={`block overflow-hidden rounded border px-1.5 py-1 ${toneBlock[coverageTone(shift)]} ${tentative ? 'border-dashed' : ''} ${
                              selfWorks ? 'ring-2 ring-[var(--pyre-gold)]' : ''
                            }`}
                          >
                            <span className="block truncate text-[11px] font-semibold leading-tight">
                              {formatCompactTime(shift.starts_at)}–
                              {formatCompactTime(shift.ends_at)} {shift.label}
                              {shift.status === 'cancelled' && ' ✕'}
                              {noLead && <span className="text-[var(--pyre-gold)]"> ⚠</span>}
                            </span>
                            <span className="block truncate font-mono text-[10px] text-white/70 leading-tight">
                              {shift.assignments.length}/{shift.staff_needed}
                              {assigned.map((a, i) => (
                                <Fragment key={a.id}>
                                  {i === 0 ? ' · ' : ', '}
                                  <span
                                    className={
                                      a.staff_id === selfId
                                        ? 'font-bold text-[var(--pyre-gold)]'
                                        : undefined
                                    }
                                  >
                                    {staffById.get(a.staff_id)?.display_name ?? '?'}
                                  </span>
                                </Fragment>
                              ))}
                            </span>
                          </a>
                        );
                      })}
                      {partClosuresOn(data?.scheduleEvents, date).map((closure) => (
                        <span
                          key={closure.id}
                          style={{
                            order:
                              shifts.filter(
                                (s) => s.starts_at.slice(0, 5) < (closure.startsAt ?? '')
                              ).length * 2,
                          }}
                          title={`${dayEventLabel(closure)}: ${closure.title}`}
                          className="block truncate rounded border border-dashed border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/[0.06] px-1.5 py-1 text-[11px] font-semibold leading-tight text-[var(--pyre-red)]"
                        >
                          {dayEventLabel(closure)} {closure.title}
                        </span>
                      ))}
                    </div>

                    {duties.length > 0 && (
                      <div className="mt-1 space-y-0.5">
                        {duties.map((duty) => (
                          <a
                            key={duty.key}
                            href={`/admin/schedule?view=week&date=${date}`}
                            title={`${duty.label} (off-shift) · ${
                              duty.staffId
                                ? (staffById.get(duty.staffId)?.display_name ?? '?')
                                : 'nobody yet'
                            }`}
                            className="block truncate rounded-sm border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 px-1 font-mono text-[10px] leading-4 text-[var(--pyre-sage)]"
                          >
                            {duty.label} ·{' '}
                            {duty.staffId ? (
                              <span
                                className={
                                  duty.staffId === selfId
                                    ? 'font-bold text-[var(--pyre-gold)]'
                                    : 'text-white/70'
                                }
                              >
                                {staffById.get(duty.staffId)?.display_name ?? '?'}
                              </span>
                            ) : (
                              <span className="text-[var(--pyre-red)]">open</span>
                            )}
                          </a>
                        ))}
                      </div>
                    )}

                    {markers.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {markers.map((marker) => (
                          <span
                            key={marker.staff.id}
                            title={`${marker.staff.display_name} off — ${marker.detail}`}
                            className="rounded-sm px-1 font-mono text-[9px] leading-4"
                            style={{
                              color: marker.color,
                              backgroundColor: `${marker.color}22`,
                              border: `1px solid ${marker.color}55`,
                            }}
                          >
                            {marker.staff.display_name[0]}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-white/50">
        <span>
          <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border border-[var(--pyre-red)]/70 bg-[var(--pyre-red)]/15 align-middle" />
          empty
        </span>
        <span>
          <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border border-[var(--pyre-gold)]/70 bg-[var(--pyre-gold)]/15 align-middle" />
          under staffed
        </span>
        <span>
          <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border border-[var(--pyre-sage)]/60 bg-[var(--pyre-sage)]/15 align-middle" />
          covered
        </span>
        {selfId && (
          <span className="text-[var(--pyre-gold)]">
            <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm ring-2 ring-[var(--pyre-gold)] align-middle" />
            you're on
          </span>
        )}
        <span className="text-[var(--pyre-red)]">
          <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border border-dashed border-[var(--pyre-red)]/70 align-middle" />
          dashed = tentative (not locked or confirmed yet)
        </span>
        <span className="text-[var(--pyre-gold)]">⚠ = no founder/shift lead on</span>
        {dutiesByDate.size > 0 && (
          <span className="text-[var(--pyre-sage)]">
            <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 align-middle" />
            off-shift duty (who has it, or open)
          </span>
        )}
        {paydays.size > 0 && (
          <span className="text-[var(--pyre-sage)]">
            <span className="mr-1 rounded-sm bg-[var(--pyre-sage)]/15 px-1 text-[9px] font-bold uppercase">
              Payday
            </span>
            = pay lands that day
          </span>
        )}
        {selfId && (
          <span className="text-[var(--pyre-gold)]">
            <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-[var(--pyre-gold)]/25 ring-1 ring-inset ring-[var(--pyre-gold)]/60 align-middle" />
            days you work
          </span>
        )}
        <span className="text-white/40">· lettered chips = time off:</span>
        {(data?.staff ?? [])
          // Employees only receive their own time off, so only their own
          // marker color is worth explaining.
          .filter((s) => s.active && (data?.canManage || s.id === selfId))
          .map((s) => (
            <span key={s.id} style={{ color: personColor.get(s.id) }}>
              ▪ {s.display_name}
            </span>
          ))}
      </div>
    </div>
  );
}
