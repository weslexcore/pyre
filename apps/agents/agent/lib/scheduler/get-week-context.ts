// The scheduler's entire world view, pre-computed: roster (with lead flags,
// weekly hour targets, shifts-per-week preferences, free-text scheduling
// notes, and each person's shifts so far this month), the target week's shifts (coverage windows
// already synced from Momence by the integrations cron), accepted
// assignments, pending shift requests, per-person availability for every
// shift, recent weekly hours and shift counts, and history patterns
// (including who usually holds which duties). All judgment-free math
// lives here (via @pyre/schedule-core) so the model only decides who works
// when.
//
// Exposed to the model only in scheduler sessions — see agent/tools/role_tools.ts.

import {
  availabilityFor,
  addDays,
  canLeadShift,
  DEFAULT_ARRIVE_BEFORE_MIN,
  DEFAULT_DUTY_CATALOG,
  DEFAULT_LEAVE_AFTER_MIN,
  defaultAssignmentWindow,
  type DutyDef,
  dutyDefFromRow,
  dutyRunsOn,
  formatDutyDays,
  isShiftDuty,
  offShiftOccurrences,
  type ShiftDutyRow,
  sortCatalog,
  rollupHours,
  slotIdOfRefs,
  type StaffRow,
  type ShiftAssignmentRow,
  type ShiftRequestRow,
  type ShiftRow,
  type TimeOffRow,
  timeToMinutes,
  utcToEastern,
  weekStartOf,
} from '@pyre/schedule-core';
import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { getDb } from '../db';

const HISTORY_WEEKS = 8;

export const getWeekContextTool = defineTool({
  description:
    'Load everything needed to draft one week of the staffing schedule: roster (with lead flags, weekly hour targets, min/preferred/max shifts per week, each person\'s own scheduling notes, and their shifts so far this month), shifts (coverage windows), accepted assignments, pending shift requests, availability per person per shift, recent weekly hours and shift counts, history patterns (including the duties each person usually holds), and the duty list (the only keys save_proposal accepts in `duties`). Call this first, before save_proposal.',
  inputSchema: z.object({
    weekStart: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('Monday of the week to draft (YYYY-MM-DD). Defaults to next week.'),
  }),
  async execute({ weekStart: requestedWeekStart }) {
    const db = getDb();

    const todayEastern = utcToEastern(new Date().toISOString()).date;
    const weekStart = requestedWeekStart
      ? weekStartOf(requestedWeekStart)
      : addDays(weekStartOf(todayEastern), 7);
    const weekEnd = addDays(weekStart, 6);
    const historyStart = addDays(weekStart, -7 * HISTORY_WEEKS);
    // The rest rule reaches a day past the week on each side: Sunday before
    // into Monday, and Sunday into the Monday after.
    const dayBefore = addDays(weekStart, -1);
    const dayAfter = addDays(weekEnd, 1);

    const [staffRes, shiftsRes, timeOffRes, dutiesRes, bufferRes, trainingRes, dutyDaysRes] =
      await Promise.all([
      db.from('staff').select('*').eq('active', true).order('display_name'),
      db
        .from('shifts')
        .select('*')
        .gte('shift_date', historyStart)
        .lte('shift_date', dayAfter)
        .eq('is_draft', false)
        .order('shift_date'),
      db.from('time_off').select('*'),
      // Admin-edited at /admin/schedule/duties; archived ones can't be assigned.
      db
        .from('shift_duties')
        .select(
          'key, label, detail, phase, side, session_default, sop_id, days, sort_order, requires_training, archived'
        )
        .eq('archived', false),
      // When people arrive before the first session and leave after the last
      // (the board's schedule settings) — what an assignment without hours gets.
      db
        .from('schedule_settings')
        .select('key, minutes')
        .in('key', ['arrive_before_min', 'leave_after_min']),
      // Who may hold the duties that require training (staff_duty_training).
      db.from('staff_duty_training').select('staff_id, duty_key'),
      // Off-shift duty days handed out (live) over the history and the week:
      // who usually does them, and which of this week's are already taken.
      db
        .from('duty_assignments')
        .select('duty_key, duty_date, staff_id')
        .gte('duty_date', historyStart)
        .lte('duty_date', weekEnd)
        .eq('is_draft', false),
    ]);
    for (const res of [staffRes, shiftsRes, timeOffRes]) {
      if (res.error) throw new Error(res.error.message);
    }

    const staff = (staffRes.data ?? []) as StaffRow[];
    const shifts = (shiftsRes.data ?? []) as ShiftRow[];
    const timeOff = (timeOffRes.data ?? []) as TimeOffRow[];
    // A failed read falls back to the built-in list rather than failing the draft.
    const allDuties: DutyDef[] = dutiesRes.error
      ? DEFAULT_DUTY_CATALOG.filter((d) => !d.archived)
      : sortCatalog(((dutiesRes.data ?? []) as ShiftDutyRow[]).map((r) => dutyDefFromRow(r, null)));
    // Shift duties go on assignments; off-shift duties (fill the carboys
    // Monday) are handed out by the day in `dutyAssignments`.
    const duties = allDuties.filter(isShiftDuty);
    const offShiftDuties = allDuties.filter((d) => !isShiftDuty(d));
    const dutyDays = (dutyDaysRes.error ? [] : (dutyDaysRes.data ?? [])) as Array<{
      duty_key: string;
      duty_date: string;
      staff_id: string;
    }>;
    // Duty key -> the staff trained on it. A failed read leaves the lists
    // empty; the proposals endpoint still drops any duty given to someone
    // untrained, so the worst case is duties left for the admin to hand out.
    const trainedByDuty = new Map<string, string[]>();
    for (const row of (trainingRes.data ?? []) as Array<{ staff_id: string; duty_key: string }>) {
      trainedByDuty.set(row.duty_key, [...(trainedByDuty.get(row.duty_key) ?? []), row.staff_id]);
    }

    const shiftIds = shifts.map((s) => s.id);
    let assignments: ShiftAssignmentRow[] = [];
    if (shiftIds.length > 0) {
      const { data, error } = await db
        .from('shift_assignments')
        .select('*')
        .in('shift_id', shiftIds)
        .eq('is_draft', false);
      if (error) throw new Error(error.message);
      assignments = (data ?? []) as ShiftAssignmentRow[];
    }

    const shiftById = new Map(shifts.map((s) => [s.id, s]));
    const weekShifts = shifts.filter(
      (s) => s.shift_date >= weekStart && s.shift_date <= weekEnd && s.status === 'active'
    );
    const historyAssignments = assignments.filter((a) => {
      const shift = shiftById.get(a.shift_id);
      return shift !== undefined && shift.shift_date < weekStart;
    });
    const weekAssignments = assignments.filter((a) => {
      const shift = shiftById.get(a.shift_id);
      return shift !== undefined && shift.shift_date >= weekStart && shift.shift_date <= weekEnd;
    });
    const adjacentAssignments = assignments.filter((a) => {
      const shift = shiftById.get(a.shift_id);
      return (
        shift !== undefined &&
        shift.status === 'active' &&
        (shift.shift_date === dayBefore || shift.shift_date === dayAfter)
      );
    });

    // Pending shift requests on the week's shifts: people who asked to work
    // a shift and are still waiting on a decision.
    let pendingRequests: ShiftRequestRow[] = [];
    if (weekShifts.length > 0) {
      const { data, error } = await db
        .from('shift_requests')
        .select('*')
        .in(
          'shift_id',
          weekShifts.map((s) => s.id)
        )
        .eq('status', 'pending');
      if (error) throw new Error(error.message);
      pendingRequests = (data ?? []) as ShiftRequestRow[];
    }

    // A missing row (or a failed read) is the built-in default, as on the board.
    const bufferMinutes = new Map(
      ((bufferRes.data ?? []) as Array<{ key: string; minutes: number | null }>).map((r) => [
        r.key,
        r.minutes,
      ])
    );
    const buffers = {
      arriveBeforeMin: bufferMinutes.get('arrive_before_min') ?? DEFAULT_ARRIVE_BEFORE_MIN,
      leaveAfterMin: bufferMinutes.get('leave_after_min') ?? DEFAULT_LEAVE_AFTER_MIN,
    };

    // The regulars of the shift slots behind this week's shifts.
    const weekSlotIds = [
      ...new Set(
        weekShifts
          .map((s) => slotIdOfRefs(s.momence_session_ids ?? []))
          .filter((id): id is string => id !== null)
      ),
    ];
    const regularsBySlot = new Map<string, string[]>();
    if (weekSlotIds.length > 0) {
      const { data, error } = await db
        .from('shift_slot_staff')
        .select('slot_id, staff_id, position')
        .in('slot_id', weekSlotIds);
      // A failed read drafts without regulars rather than failing the draft.
      if (!error) {
        for (const row of [...((data ?? []) as Array<{ slot_id: string; staff_id: string; position: number }>)].sort(
          (a, b) => a.position - b.position
        )) {
          regularsBySlot.set(row.slot_id, [...(regularsBySlot.get(row.slot_id) ?? []), row.staff_id]);
        }
      }
    }

    // Availability matrix: person × week shift.
    const shiftsOut = weekShifts.map((shift) => ({
      shiftId: shift.id,
      date: shift.shift_date,
      label: shift.label,
      startsAt: shift.starts_at.slice(0, 5),
      endsAt: shift.ends_at.slice(0, 5),
      // The hours someone gets when an assignment leaves startsAt/endsAt out.
      defaultHours: defaultAssignmentWindow(shift, buffers),
      staffNeeded: shift.staff_needed,
      // False on shifts nobody has to lead (a set-up).
      needsShiftLead: shift.needs_shift_lead ?? true,
      notes: shift.notes,
      syncFlag: shift.sync_flag,
      // Made from a shift slot: who usually works it (staff ids), first
      // choice when free. Empty for shifts not made from a slot.
      regulars: regularsBySlot.get(slotIdOfRefs(shift.momence_session_ids ?? []) ?? '') ?? [],
      // The duty keys done on this shift's day — the ones to hand out here.
      // A duty limited to other days (`duties[].days`) isn't in the list.
      dutyKeys: duties.filter((d) => dutyRunsOn(d, shift.shift_date)).map((d) => d.key),
      availability: Object.fromEntries(
        staff.map((person) => {
          const result = availabilityFor(
            timeOff,
            person.id,
            shift.shift_date,
            timeToMinutes(shift.starts_at),
            timeToMinutes(shift.ends_at)
          );
          return [
            person.id,
            {
              status: result.status,
              reasons: result.conflicts.map((c) => c.note || 'time off'),
            },
          ];
        })
      ),
    }));

    // Recent weekly hours (trailing history weeks, founders marked).
    const founderIds = new Set(staff.filter((s) => s.is_founder).map((s) => s.id));
    const weeks = rollupHours(
      historyAssignments.map((assignment) => ({
        assignment,
        shiftDate: (shiftById.get(assignment.shift_id) as ShiftRow).shift_date,
      })),
      founderIds
    );
    // Shifts per person per history week (one assignment = one shift), to
    // read beside the hours: the shifts-per-week preferences count these.
    const shiftsByWeek = new Map<string, Record<string, number>>();
    for (const a of historyAssignments) {
      const week = weekStartOf((shiftById.get(a.shift_id) as ShiftRow).shift_date);
      const counts = shiftsByWeek.get(week) ?? {};
      counts[a.staff_id] = (counts[a.staff_id] ?? 0) + 1;
      shiftsByWeek.set(week, counts);
    }
    const recentWeeklyHours = staff.map((person) => ({
      staffId: person.id,
      name: person.display_name,
      isFounder: person.is_founder,
      weekly: weeks.map((w) => ({
        weekStart: w.weekStart,
        hours: Math.round((w.byStaff[person.id] ?? 0) * 10) / 10,
        shifts: shiftsByWeek.get(w.weekStart)?.[person.id] ?? 0,
      })),
    }));

    // Each person's live shifts from the 1st of the week's month up to the
    // week, so notes that speak in months ("1-2 mornings a month") can be
    // counted. The history window (8 weeks) always reaches back that far.
    const monthStart = `${weekStart.slice(0, 7)}-01`;
    const shiftsThisMonth = (staffId: string) =>
      historyAssignments
        .filter((a) => a.staff_id === staffId)
        .map((a) => ({ a, shift: shiftById.get(a.shift_id) as ShiftRow }))
        .filter(({ shift }) => shift.shift_date >= monthStart && shift.status === 'active')
        .sort((x, y) => x.shift.shift_date.localeCompare(y.shift.shift_date))
        .map(({ a, shift }) => ({
          date: shift.shift_date,
          label: shift.label,
          startsAt: a.starts_at.slice(0, 5),
          endsAt: a.ends_at.slice(0, 5),
        }));

    // History patterns: per person, how often they worked each label/weekday
    // and how often they held each duty — the basis for proposing who does
    // what on the draft.
    const historyPatterns = staff.map((person) => {
      const theirs = historyAssignments.filter((a) => a.staff_id === person.id);
      const byLabel: Record<string, number> = {};
      const byWeekday: Record<string, number> = {};
      const byDuty: Record<string, number> = {};
      for (const a of theirs) {
        const shift = shiftById.get(a.shift_id) as ShiftRow;
        byLabel[shift.label] = (byLabel[shift.label] ?? 0) + 1;
        const weekday = new Date(`${shift.shift_date}T00:00:00Z`).getUTCDay();
        byWeekday[String(weekday)] = (byWeekday[String(weekday)] ?? 0) + 1;
        for (const duty of a.duties ?? []) byDuty[duty] = (byDuty[duty] ?? 0) + 1;
      }
      // Off-shift duty days they've done count under the same keys.
      for (const d of dutyDays) {
        if (d.staff_id === person.id && d.duty_date < weekStart) {
          byDuty[d.duty_key] = (byDuty[d.duty_key] ?? 0) + 1;
        }
      }
      return { staffId: person.id, name: person.display_name, byLabel, byWeekday, byDuty };
    });

    return {
      weekStart,
      weekEnd,
      staff: staff.map((s) => ({
        staffId: s.id,
        name: s.display_name,
        isFounder: s.is_founder,
        canLead: canLeadShift(s),
        // May be on call. The server picks who is on call from your draft
        // (save_proposal returns it); you don't assign it.
        onCall: s.on_call_eligible,
        targetHoursPerWeek: s.target_hours_per_week,
        // Shifts this week, counting existingAssignments: aim at preferred,
        // reach min where you can; max is a hard cap the server enforces.
        minShiftsPerWeek: s.min_shifts_per_week,
        preferredShiftsPerWeek: s.preferred_shifts_per_week,
        maxShiftsPerWeek: s.max_shifts_per_week,
        // Their own words on when they like to work — a soft preference.
        schedulingNotes: s.scheduling_notes,
        // Live shifts from the 1st of weekStart's month to the day before
        // weekStart; this week's are in existingAssignments.
        shiftsThisMonth: shiftsThisMonth(s.id),
      })),
      shifts: shiftsOut,
      pendingShiftRequests: pendingRequests.map((r) => ({
        shiftId: r.shift_id,
        staffId: r.staff_id,
        // The hours they asked to work; null on legacy requests (then the
        // shift's defaultHours).
        requestedStartsAt: r.requested_starts_at?.slice(0, 5) ?? null,
        requestedEndsAt: r.requested_ends_at?.slice(0, 5) ?? null,
        note: r.note,
      })),
      existingAssignments: weekAssignments.map((a) => ({
        shiftId: a.shift_id,
        staffId: a.staff_id,
        startsAt: a.starts_at.slice(0, 5),
        endsAt: a.ends_at.slice(0, 5),
        // Jobs already spoken for on this shift, so a draft doesn't hand the
        // same one to two people.
        duties: a.duties,
        // A note already left for this person here, so a draft doesn't
        // repeat it on someone else.
        note: a.notes ?? null,
      })),
      // Live assignments the day before and after the week, for the rest
      // rule: an evening close on the Sunday before rules out a Monday open,
      // and a Sunday close in this week rules out opening the Monday after.
      adjacentAssignments: adjacentAssignments.map((a) => {
        const shift = shiftById.get(a.shift_id) as ShiftRow;
        return {
          date: shift.shift_date,
          staffId: a.staff_id,
          startsAt: a.starts_at.slice(0, 5),
          endsAt: a.ends_at.slice(0, 5),
        };
      }),
      recentWeeklyHours,
      historyPatterns,
      // The jobs an assignment can hold, in shift order. `side` pairs set-up
      // and break-down halves (whoever takes A at set-up takes A at break
      // down); `sessionDefault` is the in-session duty that half usually takes.
      duties: duties.map((d) => ({
        key: d.key,
        label: d.label,
        detail: d.detail,
        phase: d.phase,
        side: d.side,
        sessionDefault: d.sessionDefault,
        // "Every day", or the days it's done ("Fri–Sun", "Wed"). Each shift's
        // dutyKeys already applies it.
        days: formatDutyDays(d.days),
        // Only the staff in trainedStaffIds may hold it; anyone else's is
        // dropped from the draft.
        requiresTraining: d.requiresTraining,
        ...(d.requiresTraining && { trainedStaffIds: trainedByDuty.get(d.key) ?? [] }),
      })),
      // Jobs done on their days whether or not anyone works a shift (fill the
      // carboys Monday). Hand each open day in offShiftDays to one person in
      // save_proposal's dutyAssignments.
      offShiftDuties: offShiftDuties.map((d) => ({
        key: d.key,
        label: d.label,
        detail: d.detail,
        days: formatDutyDays(d.days),
        requiresTraining: d.requiresTraining,
        ...(d.requiresTraining && { trainedStaffIds: trainedByDuty.get(d.key) ?? [] }),
      })),
      // Every day this week an off-shift duty is done. assignedStaffId is
      // set when someone already has it (leave those alone); offAllDay lists
      // the people with time off covering the whole day.
      offShiftDays: offShiftOccurrences(offShiftDuties, weekStart, weekEnd).map((o) => ({
        dutyKey: o.duty.key,
        date: o.date,
        assignedStaffId:
          dutyDays.find((d) => d.duty_key === o.duty.key && d.duty_date === o.date)?.staff_id ??
          null,
        offAllDay: staff
          .filter(
            (person) => availabilityFor(timeOff, person.id, o.date, 0, 24 * 60).status === 'busy'
          )
          .map((person) => person.id),
      })),
    };
  },
});
