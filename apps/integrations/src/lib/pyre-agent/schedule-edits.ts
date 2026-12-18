// Pyre Agent and the live staff schedule: who is on a shift and what they
// hold there, the requests people make (to work a shift, for a sub, to swap,
// to change their hours), and time off and shift preferences. Each is a
// pending Pyre Agent action like any other: nothing changes until the person
// presses Apply, which replays the dashboard's own calls as them
// (/api/admin/shift-assignments, shift-requests, hours-change-requests,
// shift-sub, shift-swap, schedule-time-off, staff-preferences), so the same
// checks, change log, emails and notifications run as if they had clicked it
// through on /admin/schedule.
//
// Who may propose what is the board's own rule, checked here so a change the
// person could never apply is refused while the agent can still fix it:
//   - crew changes (schedule_crew.change): schedule managers only.
//   - request decisions (schedule_request.decide): a manager approves or
//     denies shift requests and hours changes, cancels any sub request and
//     declines any swap; everyone withdraws their own asks, takes an open
//     sub, cancels their own sub request, and answers the swaps offered them.
//   - time off and preferences (schedule_availability.change): a manager for
//     anyone, everyone else for themselves.
// The routes check again on Apply, with the person's grants as they are then.
//
// The plan* functions are pure (the rows come from the check* loaders), so
// schedule-edits.test.ts pins them down without a database. Server-only.

import {
  availabilityFor,
  type DutyCatalog,
  type DutyTraining,
  defaultAssignmentWindow,
  dutyLabel,
  formatClock,
  isShiftDuty,
  parseDayOfWeek,
  timeToMinutes,
  todayEastern,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PageAccess } from '@/components/admin/adminTools';
import type {
  HoursChangeRequestRow,
  ShiftAssignmentRow,
  ShiftRequestRow,
  SubRequestRow,
  SubSwapOfferRow,
  TimeOffRow,
} from '@/lib/db';
import { isUuid } from '@/lib/http/json';
import { describeTimeOff } from '@/lib/schedule/change-log';
import { loadDutyCatalog, loadDutyTraining } from '@/lib/schedule/duties';
import { getShiftBufferSettings } from '@/lib/schedule/settings';
import { parseShiftPrefs, type ShiftPrefs } from '@/lib/schedule/shift-prefs';
import { parseTimeOffEntry } from '@/lib/schedule/time-off-validate';
import { parseAssignmentFields, TIME_RE, trainingError } from '@/lib/schedule/validate';
import {
  AVAILABILITY_HREF,
  findPeople,
  loadRoster,
  type RosterRow,
  SCHEDULE_HREF,
  type ScheduleViewer,
  scheduleWeekUrl,
  viewerFor,
  weekdayOf,
} from './schedule-reads';
import type { ApplyStep } from './types';

export const SHIFT_ASSIGNMENTS_API = '/api/admin/shift-assignments';
export const SHIFT_REQUESTS_API = '/api/admin/shift-requests';
export const HOURS_CHANGES_API = '/api/admin/hours-change-requests';
export const SHIFT_SUB_API = '/api/admin/shift-sub';
export const SHIFT_SWAP_API = '/api/admin/shift-swap';
export const TIME_OFF_API = '/api/admin/schedule-time-off';
export const STAFF_PREFS_API = '/api/admin/staff-preferences';

/** The calls each kind may replay, as "METHOD path" (see ALLOWED_STEPS in ./actions). */
export const CREW_STEPS: ReadonlySet<string> = new Set([
  `POST ${SHIFT_ASSIGNMENTS_API}`,
  `PATCH ${SHIFT_ASSIGNMENTS_API}`,
  `DELETE ${SHIFT_ASSIGNMENTS_API}`,
]);
export const REQUEST_STEPS: ReadonlySet<string> = new Set([
  `PATCH ${SHIFT_REQUESTS_API}`,
  `DELETE ${SHIFT_REQUESTS_API}`,
  `PATCH ${HOURS_CHANGES_API}`,
  `DELETE ${HOURS_CHANGES_API}`,
  `PATCH ${SHIFT_SUB_API}`,
  `DELETE ${SHIFT_SUB_API}`,
  `PATCH ${SHIFT_SWAP_API}`,
]);
export const AVAILABILITY_STEPS: ReadonlySet<string> = new Set([
  `POST ${TIME_OFF_API}`,
  `PATCH ${TIME_OFF_API}`,
  `DELETE ${TIME_OFF_API}`,
  `PATCH ${STAFF_PREFS_API}`,
]);

const MAX_CHANGES = 30;
const MAX_SUMMARY = 300;

export interface Plan {
  summary: string;
  details: string[];
  steps: ApplyStep[];
  target: { label: string; href: string };
}
export type Checked = { ok: true; proposal: Plan } | { ok: false; error: string };
type Fail = { ok: false; error: string };

const fail = (error: string): Fail => ({ ok: false, error });

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function clip(text: string, length = MAX_SUMMARY): string {
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
}

/** HH:MM from a time column (HH:MM:SS) or an input. */
const hhmm = (time: string): string => time.slice(0, 5);

function windowLabel(startsAt: string, endsAt: string): string {
  return `${formatClock(hhmm(startsAt))}–${formatClock(hhmm(endsAt))}`;
}

/** The shift fields these plans read. */
export interface EditShift {
  id: string;
  shift_date: string;
  label: string;
  starts_at: string;
  ends_at: string;
  sessions_start_at?: string | null;
  sessions_end_at?: string | null;
  status: string;
  is_draft: boolean;
}

const SHIFT_COLUMNS =
  'id, shift_date, label, starts_at, ends_at, sessions_start_at, sessions_end_at, status, is_draft';

/** "Thu 2026-12-24 · Morning (10am–2pm)". */
function shiftLine(shift: EditShift | undefined): string {
  if (!shift) return 'a shift that no longer exists';
  return `${weekdayOf(shift.shift_date)} ${shift.shift_date} · ${shift.label} (${windowLabel(shift.starts_at, shift.ends_at)})`;
}

/** The lists for a plan's parts: one line reads as the summary, several are counted. */
function planOf(
  details: string[],
  steps: ApplyStep[],
  many: string,
  target: Plan['target']
): Checked {
  return {
    ok: true,
    proposal: {
      summary: details.length === 1 ? clip(details[0]) : `${details.length} ${many}`,
      details,
      steps,
      target,
    },
  };
}

/** The changes of a proposal as a list of objects, or why not. */
function listOf(value: unknown, name: string): Record<string, unknown>[] | Fail {
  if (!Array.isArray(value) || value.length === 0) return fail(`${name} must be a non-empty list`);
  if (value.length > MAX_CHANGES) return fail(`At most ${MAX_CHANGES} ${name} at once`);
  return value.map(rec);
}

/**
 * One person by name: "me" (or nothing) is the asker; otherwise a display
 * name, or the start of one, that only one person has. People still on the
 * roster win over those who have left.
 */
function pickPerson(
  staff: RosterRow[],
  viewer: ScheduleViewer,
  raw: unknown
): { ok: true; person: RosterRow } | Fail {
  const name = str(raw);
  if (!name || name.toLowerCase() === 'me') {
    const self = staff.find((s) => s.id === viewer.selfId);
    return self
      ? { ok: true, person: self }
      : fail('No staff record matches this person’s login email, so "me" is nobody on the roster');
  }
  const matches = findPeople(staff, name);
  const active = matches.filter((s) => s.active);
  const pool = active.length > 0 ? active : matches;
  if (pool.length === 0) return fail(`No one on the roster is called "${name}"`);
  if (pool.length > 1) {
    return fail(`"${name}" matches ${pool.map((m) => m.display_name).join(', ')}; say which one`);
  }
  return { ok: true, person: pool[0] };
}

// --- Crew: who is on a live shift, their hours, duties and note ---

export interface CrewContext {
  staff: RosterRow[];
  shifts: EditShift[];
  /** Every assignment on those shifts, drafts included. */
  assignments: ShiftAssignmentRow[];
  catalog: DutyCatalog;
  training: DutyTraining;
  /** Time off of everyone, for the heads-up an overlapping assignment gets. */
  timeOff: TimeOffRow[];
  buffers: Parameters<typeof defaultAssignmentWindow>[1];
}

/** Duty keys from the names the agent gave: a key, or a label in either case. */
function resolveDuties(
  catalog: DutyCatalog,
  raw: unknown,
  held: readonly string[]
): { ok: true; keys: string[] } | Fail {
  if (!Array.isArray(raw)) return fail('duties must be a list of duty names');
  const live = catalog.filter((d) => isShiftDuty(d) && !d.archived);
  const pool = [...live, ...catalog.filter((d) => held.includes(d.key) && !live.includes(d))];
  const keys: string[] = [];
  for (const item of raw) {
    const wanted = str(item).toLowerCase();
    if (!wanted) continue;
    const def =
      pool.find((d) => d.key === wanted) ?? pool.find((d) => d.label.toLowerCase() === wanted);
    if (!def) {
      return fail(
        `No shift duty "${str(item)}"; the duties are ${live.map((d) => `${d.label} (${d.key})`).join(', ')}`
      );
    }
    if (!keys.includes(def.key)) keys.push(def.key);
  }
  return { ok: true, keys };
}

function dutyNames(catalog: DutyCatalog, keys: readonly string[]): string {
  return keys.length > 0 ? keys.map((key) => dutyLabel(catalog, key)).join(', ') : 'none';
}

/** An optional HH:MM input, or the error. */
function timeInput(value: unknown, field: string): { ok: true; value: string | undefined } | Fail {
  if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
  if (typeof value !== 'string' || !TIME_RE.test(value))
    return fail(`${field} must be 24-hour HH:MM`);
  return { ok: true, value: hhmm(value) };
}

/**
 * Crew changes as the board's own calls. Each change names a shift by id
 * (from get_shifts) and a person by name:
 *   add     — put them on, with hours (default: the shift's usual hours), duties, a note
 *   update  — their hours, duties (the whole set) or note
 *   remove  — take them off
 *   replace — `with` takes over the person's hours and duties; the person
 *             comes off only once the other is on
 */
export function planCrewChanges(
  ctx: CrewContext,
  viewer: ScheduleViewer,
  input: Record<string, unknown>
): Checked {
  const changes = listOf(input.changes, 'changes');
  if (!Array.isArray(changes)) return changes;

  const shiftById = new Map(ctx.shifts.map((s) => [s.id, s]));
  const onShift = new Map<string, ShiftAssignmentRow>();
  for (const a of ctx.assignments) onShift.set(`${a.shift_id}:${a.staff_id}`, a);
  const touched = new Set<string>();
  const steps: ApplyStep[] = [];
  const details: string[] = [];
  let firstDate: string | null = null;

  /** The call that puts someone on a shift, checked as the route will check it. */
  const adding = (
    shift: EditShift,
    person: RosterRow,
    opts: { startsAt?: string; endsAt?: string; duties?: string[]; notes?: unknown }
  ): { ok: true; step: ApplyStep; hours: string; heldLine: string; headsUp: string } | Fail => {
    const name = person.display_name;
    if (shift.status !== 'active') return fail(`${shiftLine(shift)} is cancelled`);
    if (!person.active) return fail(`${name} is no longer on the active roster`);
    const existing = onShift.get(`${shift.id}:${person.id}`);
    if (existing) {
      return fail(
        existing.is_draft
          ? `${name} is already on ${shiftLine(shift)} in the week's open draft; confirm or revise the draft instead`
          : `${name} is already on ${shiftLine(shift)}; use update to change their hours or duties`
      );
    }
    const defaults = defaultAssignmentWindow(shift, ctx.buffers);
    const startsAt = opts.startsAt ?? hhmm(defaults.startsAt);
    const endsAt = opts.endsAt ?? hhmm(defaults.endsAt);
    if (endsAt <= startsAt) return fail('endsAt must be after startsAt');
    const body: Record<string, unknown> = {
      shiftId: shift.id,
      staffId: person.id,
      startsAt,
      endsAt,
      ...(opts.duties ? { duties: opts.duties } : {}),
      ...(typeof opts.notes === 'string' && opts.notes.trim() ? { notes: opts.notes.trim() } : {}),
    };
    const fields = parseAssignmentFields(body, ctx.catalog);
    if (typeof fields === 'string') return fail(fields);
    const duties = (fields.duties as string[] | undefined) ?? [];
    const untrained = trainingError(ctx.catalog, ctx.training, person.id, name, duties);
    if (untrained) return fail(untrained);
    if (fields.duties) body.duties = duties;
    const busy =
      availabilityFor(
        ctx.timeOff,
        person.id,
        shift.shift_date,
        timeToMinutes(startsAt),
        timeToMinutes(endsAt)
      ).status !== 'free';
    return {
      ok: true,
      step: { method: 'POST', path: SHIFT_ASSIGNMENTS_API, body },
      hours: windowLabel(startsAt, endsAt),
      heldLine: duties.length > 0 ? `; duties: ${dutyNames(ctx.catalog, duties)}` : '',
      headsUp: busy ? ` Heads up: ${name} has time off during those hours.` : '',
    };
  };

  for (const [index, change] of changes.entries()) {
    const at = `changes[${index}]`;
    const bad = (error: string) => fail(`${at}: ${error}`);
    if (!isUuid(change.shiftId)) return bad('shiftId must be a shift id from get_shifts');
    const shift = shiftById.get(change.shiftId);
    if (!shift) return bad('there is no shift with that id');
    if (shift.is_draft) {
      return bad(`${shiftLine(shift)} is still a draft; confirm it or ask for a revision instead`);
    }
    firstDate ??= shift.shift_date;
    const found = pickPerson(ctx.staff, viewer, change.person);
    if (!found.ok) return bad(found.error);
    const person = found.person;
    const name = person.display_name;
    const key = `${shift.id}:${person.id}`;
    if (touched.has(key))
      return bad(`${name} on ${shiftLine(shift)} is changed twice; make it one change`);
    touched.add(key);

    const starts = timeInput(change.startsAt, 'startsAt');
    if (!starts.ok) return bad(starts.error);
    const ends = timeInput(change.endsAt, 'endsAt');
    if (!ends.ok) return bad(ends.error);

    /** Their live assignment on the shift, for the ops that need one. */
    const current = (): { ok: true; row: ShiftAssignmentRow } | Fail => {
      const row = onShift.get(key);
      if (!row) return fail(`${name} is not on ${shiftLine(shift)}`);
      if (row.is_draft) {
        return fail(
          `${name} is only on ${shiftLine(shift)} in the week's open draft; confirm or revise the draft instead`
        );
      }
      return { ok: true, row };
    };

    switch (change.op) {
      case 'add': {
        let duties: string[] | undefined;
        if (change.duties !== undefined) {
          const resolved = resolveDuties(ctx.catalog, change.duties, []);
          if (!resolved.ok) return bad(resolved.error);
          duties = resolved.keys;
        }
        const added = adding(shift, person, {
          startsAt: starts.value,
          endsAt: ends.value,
          duties,
          notes: change.notes,
        });
        if (!added.ok) return bad(added.error);
        steps.push(added.step);
        details.push(
          `Add ${name} to ${shiftLine(shift)}, ${added.hours}${added.heldLine}.${added.headsUp}`
        );
        break;
      }
      case 'update': {
        const held = current();
        if (!held.ok) return bad(held.error);
        const row = held.row;
        const body: Record<string, unknown> = {};
        const parts: string[] = [];
        const startsAt = starts.value ?? hhmm(row.starts_at);
        const endsAt = ends.value ?? hhmm(row.ends_at);
        if (startsAt !== hhmm(row.starts_at) || endsAt !== hhmm(row.ends_at)) {
          if (endsAt <= startsAt) return bad('endsAt must be after startsAt');
          if (startsAt !== hhmm(row.starts_at)) body.startsAt = startsAt;
          if (endsAt !== hhmm(row.ends_at)) body.endsAt = endsAt;
          parts.push(
            `hours ${windowLabel(startsAt, endsAt)} (was ${windowLabel(row.starts_at, row.ends_at)})`
          );
        }
        if (change.duties !== undefined) {
          const resolved = resolveDuties(ctx.catalog, change.duties, row.duties);
          if (!resolved.ok) return bad(resolved.error);
          const fields = parseAssignmentFields({ duties: resolved.keys }, ctx.catalog, row.duties);
          if (typeof fields === 'string') return bad(fields);
          const duties = fields.duties as string[];
          if (JSON.stringify(duties) !== JSON.stringify(row.duties)) {
            const untrained = trainingError(
              ctx.catalog,
              ctx.training,
              person.id,
              name,
              duties,
              row.duties
            );
            if (untrained) return bad(untrained);
            body.duties = duties;
            parts.push(
              `duties: ${dutyNames(ctx.catalog, duties)} (was ${dutyNames(ctx.catalog, row.duties)})`
            );
          }
        }
        if (change.notes !== undefined) {
          const notes = str(change.notes).slice(0, 500) || null;
          if (notes !== (row.notes ?? null)) {
            body.notes = notes;
            parts.push(notes ? `note: ${clip(notes, 200)}` : 'clear their note');
          }
        }
        if (parts.length === 0) return bad(`that would not change anything for ${name}`);
        steps.push({ method: 'PATCH', path: SHIFT_ASSIGNMENTS_API, body: { id: row.id, ...body } });
        details.push(`${name} on ${shiftLine(shift)}: ${parts.join('; ')}.`);
        break;
      }
      case 'remove': {
        const held = current();
        if (!held.ok) return bad(held.error);
        steps.push({
          method: 'DELETE',
          path: SHIFT_ASSIGNMENTS_API,
          query: { id: held.row.id },
          body: {},
        });
        details.push(`Take ${name} off ${shiftLine(shift)}.`);
        break;
      }
      case 'replace': {
        const held = current();
        if (!held.ok) return bad(held.error);
        const row = held.row;
        if (!str(change.with)) return bad('with is required: who takes the shift over');
        const other = pickPerson(ctx.staff, viewer, change.with);
        if (!other.ok) return bad(other.error);
        const arriving = other.person;
        if (arriving.id === person.id) return bad(`${name} cannot replace themselves`);
        const arrivingKey = `${shift.id}:${arriving.id}`;
        if (touched.has(arrivingKey)) {
          return bad(
            `${arriving.display_name} on ${shiftLine(shift)} is changed twice; make it one change`
          );
        }
        touched.add(arrivingKey);
        // The duties carry over unless others are named; one that has been
        // retired since stays behind with the person leaving.
        let duties: string[];
        if (change.duties !== undefined) {
          const resolved = resolveDuties(ctx.catalog, change.duties, []);
          if (!resolved.ok) return bad(resolved.error);
          duties = resolved.keys;
        } else {
          const live = new Set(
            ctx.catalog.filter((d) => isShiftDuty(d) && !d.archived).map((d) => d.key)
          );
          duties = row.duties.filter((d) => live.has(d));
        }
        const added = adding(shift, arriving, {
          startsAt: starts.value ?? hhmm(row.starts_at),
          endsAt: ends.value ?? hhmm(row.ends_at),
          duties,
          notes: change.notes,
        });
        if (!added.ok) {
          return bad(
            change.duties === undefined && /isn't trained/.test(added.error)
              ? `${added.error} Or give duties to hand ${arriving.display_name} other ones.`
              : added.error
          );
        }
        const addIndex = steps.length;
        steps.push(added.step);
        steps.push({
          method: 'DELETE',
          path: SHIFT_ASSIGNMENTS_API,
          query: { id: row.id },
          body: {},
          after: addIndex,
        });
        details.push(
          `Replace ${name} with ${arriving.display_name} on ${shiftLine(shift)}, ${added.hours}${added.heldLine}.${added.headsUp}`
        );
        break;
      }
      default:
        return bad('op must be add, update, remove or replace');
    }
  }

  return planOf(details, steps, 'crew changes', {
    label: 'Staff schedule',
    href: firstDate ? scheduleWeekUrl(firstDate) : SCHEDULE_HREF,
  });
}

function check(result: { error: { message: string } | null }, what: string) {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
}

/** The uuids under `field` across a list of changes. */
function idsIn(list: unknown, field: string): string[] {
  if (!Array.isArray(list)) return [];
  return [
    ...new Set(list.map((item) => rec(item)[field]).filter((id): id is string => isUuid(id))),
  ];
}

async function loadShifts(db: SupabaseClient, ids: string[]): Promise<EditShift[]> {
  if (ids.length === 0) return [];
  const result = await db.from('shifts').select(SHIFT_COLUMNS).in('id', ids);
  check(result, 'shifts');
  return (result.data ?? []) as unknown as EditShift[];
}

/** Change who is on live shifts, and their hours and duties. Schedule managers only. */
export async function checkCrewChange(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: Record<string, unknown>
): Promise<Checked> {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  if (!viewer.canManage) {
    return fail('This person cannot manage the schedule, so they cannot change who is on a shift');
  }
  const shiftIds = idsIn(input.changes, 'shiftId');
  const [shifts, assignments, timeOff, catalog, buffers] = await Promise.all([
    loadShifts(db, shiftIds),
    shiftIds.length > 0
      ? db.from('shift_assignments').select('*').in('shift_id', shiftIds)
      : Promise.resolve({ data: [], error: null }),
    db.from('time_off').select('*'),
    loadDutyCatalog(db),
    getShiftBufferSettings(),
  ]);
  check(assignments, 'assignments');
  check(timeOff, 'time off');
  let training: DutyTraining;
  try {
    training = await loadDutyTraining(db);
  } catch {
    return fail('Who is trained on which duty could not be read just now; try again');
  }
  return planCrewChanges(
    {
      staff,
      shifts,
      assignments: (assignments.data ?? []) as ShiftAssignmentRow[],
      catalog,
      training,
      timeOff: (timeOff.data ?? []) as TimeOffRow[],
      buffers,
    },
    viewer,
    input
  );
}

// --- Requests: shift requests, hours changes, sub requests, swap offers ---

export const DECISION_TYPES = ['shift', 'hours', 'sub', 'swap'] as const;
export type DecisionType = (typeof DECISION_TYPES)[number];

export interface DecisionContext {
  staff: RosterRow[];
  shifts: EditShift[];
  shiftRequests: ShiftRequestRow[];
  hoursChanges: HoursChangeRequestRow[];
  /** The sub requests named, and the ones the named swap offers are on. */
  subRequests: SubRequestRow[];
  swapOffers: SubSwapOfferRow[];
  /** Shifts the asker is already on (any of the sub requests' shifts). */
  selfShiftIds: ReadonlySet<string>;
  today: string;
}

const NOT_VISIBLE: Record<DecisionType, string> = {
  shift: 'there is no shift request with that id this person can act on',
  hours: 'there is no hours change with that id this person can act on',
  sub: 'there is no sub request with that id',
  swap: 'there is no swap offer with that id this person can act on',
};

/**
 * Decisions on requests as the board's own calls. Each names a request by
 * type and id (from get_schedule_requests) and an action:
 *   shift, hours — approve | deny (managers, with an optional note the
 *                  requester is sent) | withdraw (their own, or a manager)
 *   sub          — claim (take the shift themselves) | cancel (their own, or a manager)
 *   swap         — accept (the person who asked for the sub) | decline
 *                  (them, or a manager) | withdraw (the person who offered)
 */
export function planRequestDecisions(
  ctx: DecisionContext,
  viewer: ScheduleViewer,
  input: Record<string, unknown>
): Checked {
  const decisions = listOf(input.decisions, 'decisions');
  if (!Array.isArray(decisions)) return decisions;

  const self = viewer.selfId;
  const nameOf = new Map(ctx.staff.map((s) => [s.id, s.display_name]));
  const who = (id: string | null) => (id ? (nameOf.get(id) ?? 'Someone') : 'Someone');
  const shiftById = new Map(ctx.shifts.map((s) => [s.id, s]));
  const subById = new Map(ctx.subRequests.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const steps: ApplyStep[] = [];
  const details: string[] = [];
  let firstDate: string | null = null;

  for (const [index, decision] of decisions.entries()) {
    const bad = (error: string) => fail(`decisions[${index}]: ${error}`);
    const type = decision.type as DecisionType;
    if (!(DECISION_TYPES as readonly string[]).includes(String(decision.type))) {
      return bad('type must be shift, hours, sub or swap');
    }
    const id = decision.id;
    if (!isUuid(id)) return bad('id must be a request id from get_schedule_requests');
    if (seen.has(id)) return bad('that request is decided twice; make it one decision');
    seen.add(id);
    const action = str(decision.action);
    const note = str(decision.note).slice(0, 500);
    const noted = note ? ` Note to them: ${clip(note, 200)}` : '';

    if (type === 'shift' || type === 'hours') {
      const row =
        type === 'shift'
          ? ctx.shiftRequests.find((r) => r.id === id)
          : ctx.hoursChanges.find((r) => r.id === id);
      // Other people's asks are the managers' business only.
      if (!row || (!viewer.canManage && row.staff_id !== self)) return bad(NOT_VISIBLE[type]);
      if (row.status !== 'pending') return bad(`that request was already ${row.status}`);
      const shift = shiftById.get(row.shift_id);
      firstDate ??= shift?.shift_date ?? null;
      const mine = row.staff_id === self;
      const whose = mine ? 'your' : `${who(row.staff_id)}'s`;
      const hours = (r: {
        requested_starts_at: string | null;
        requested_ends_at: string | null;
      }) =>
        r.requested_starts_at && r.requested_ends_at
          ? windowLabel(r.requested_starts_at, r.requested_ends_at)
          : null;
      const asked = hours(row);
      const what =
        type === 'shift'
          ? `${whose} request to work ${shiftLine(shift)}${asked ? `, ${asked}` : ''}`
          : `${whose} hours change on ${shiftLine(shift)}: ${windowLabel((row as HoursChangeRequestRow).from_starts_at, (row as HoursChangeRequestRow).from_ends_at)} to ${asked}`;
      const path = type === 'shift' ? SHIFT_REQUESTS_API : HOURS_CHANGES_API;
      if (action === 'approve' || action === 'deny') {
        if (!viewer.canManage) {
          return bad(
            'only a schedule manager can approve or deny it; this person can withdraw their own'
          );
        }
        if (action === 'approve') {
          if (!shift) return bad('the shift no longer exists, so it can only be denied');
          if (shift.status !== 'active')
            return bad('the shift is cancelled, so it can only be denied');
        }
        steps.push({
          method: 'PATCH',
          path,
          body: { id, action, ...(note ? { note } : {}) },
        });
        details.push(`${action === 'approve' ? 'Approve' : 'Deny'} ${what}.${noted}`);
      } else if (action === 'withdraw') {
        steps.push({ method: 'DELETE', path, query: { id }, body: {} });
        details.push(`Withdraw ${what}.`);
      } else {
        return bad(
          `action for ${type === 'shift' ? 'a shift request' : 'an hours change'} must be approve, deny or withdraw`
        );
      }
      continue;
    }

    if (type === 'sub') {
      const sub = subById.get(id);
      if (!sub) return bad(NOT_VISIBLE.sub);
      if (sub.status !== 'open') return bad(`that sub request was already ${sub.status}`);
      const shift = shiftById.get(sub.shift_id);
      firstDate ??= shift?.shift_date ?? null;
      const mine = sub.requester_staff_id === self;
      const requester = who(sub.requester_staff_id);
      const hours = windowLabel(sub.starts_at, sub.ends_at);
      if (action === 'claim') {
        if (!self)
          return bad(
            'no staff record matches this person’s login email, so they cannot take a shift'
          );
        if (mine) return bad('this is their own sub request; they cannot take it themselves');
        if (shift?.status !== 'active' || shift.is_draft) {
          return bad('the shift no longer exists or was cancelled');
        }
        if (shift.shift_date < ctx.today) return bad('that shift is in the past');
        if (ctx.selfShiftIds.has(shift.id)) return bad('they are already on that shift');
        steps.push({ method: 'PATCH', path: SHIFT_SUB_API, body: { id, action: 'claim' } });
        details.push(
          `Take ${requester}'s shift yourself: ${shiftLine(shift)}, ${hours}. ${requester} comes off it and is told.`
        );
      } else if (action === 'cancel') {
        if (!viewer.canManage && !mine) {
          return bad('only the person who asked for the sub, or a schedule manager, can cancel it');
        }
        steps.push({ method: 'DELETE', path: SHIFT_SUB_API, query: { id }, body: {} });
        details.push(
          `Cancel ${mine ? 'your' : `${requester}'s`} sub request for ${shiftLine(shift)}, ${hours}. ${mine ? 'You stay' : `${requester} stays`} on the shift.`
        );
      } else {
        return bad('action for a sub request must be claim or cancel');
      }
      continue;
    }

    // A swap offer on someone's sub request.
    const offer = ctx.swapOffers.find((o) => o.id === id);
    const sub = offer ? subById.get(offer.sub_request_id) : undefined;
    const party =
      viewer.canManage || offer?.offerer_staff_id === self || sub?.requester_staff_id === self;
    if (!offer || !sub || !party) return bad(NOT_VISIBLE.swap);
    if (offer.status !== 'pending') return bad(`that swap offer was already ${offer.status}`);
    const takes = shiftById.get(sub.shift_id);
    const gives = shiftById.get(offer.offered_shift_id);
    firstDate ??= takes?.shift_date ?? null;
    const offerer = who(offer.offerer_staff_id);
    const requester = who(sub.requester_staff_id);
    const trade = `${offerer} takes ${shiftLine(takes)}; ${requester} takes ${shiftLine(gives)}, ${windowLabel(offer.starts_at, offer.ends_at)}`;
    if (action === 'accept') {
      if (sub.requester_staff_id !== self) {
        return bad(`only ${requester}, who asked for the sub, can accept a swap`);
      }
      if (sub.status !== 'open') return bad(`the sub request was already ${sub.status}`);
      details.push(`Accept ${offerer}'s swap: ${trade}.`);
    } else if (action === 'decline') {
      if (sub.requester_staff_id !== self && !viewer.canManage) {
        return bad(
          `only ${requester}, who asked for the sub, or a schedule manager can decline a swap`
        );
      }
      details.push(`Decline ${offerer}'s swap offer (${trade}). The sub request stays open.`);
    } else if (action === 'withdraw') {
      if (offer.offerer_staff_id !== self) {
        return bad(`only ${offerer}, who made the offer, can withdraw it`);
      }
      details.push(`Withdraw your swap offer to ${requester} (${trade}).`);
    } else {
      return bad('action for a swap offer must be accept, decline or withdraw');
    }
    steps.push({ method: 'PATCH', path: SHIFT_SWAP_API, body: { id, action } });
  }

  return planOf(details, steps, 'schedule request decisions', {
    label: 'Staff schedule',
    href: firstDate ? scheduleWeekUrl(firstDate) : SCHEDULE_HREF,
  });
}

async function rowsById<T>(db: SupabaseClient, table: string, ids: string[]): Promise<T[]> {
  if (ids.length === 0) return [];
  const result = await db.from(table).select('*').in('id', ids);
  check(result, table);
  return (result.data ?? []) as T[];
}

/** Decide requests on the schedule; anyone with the Schedule page, within what the board lets them. */
export async function checkRequestDecisions(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: Record<string, unknown>
): Promise<Checked> {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  const list = Array.isArray(input.decisions) ? input.decisions.map(rec) : [];
  const idsOf = (type: DecisionType) =>
    idsIn(
      list.filter((d) => d.type === type),
      'id'
    );
  const [shiftRequests, hoursChanges, swapOffers] = await Promise.all([
    rowsById<ShiftRequestRow>(db, 'shift_requests', idsOf('shift')),
    rowsById<HoursChangeRequestRow>(db, 'hours_change_requests', idsOf('hours')),
    rowsById<SubSwapOfferRow>(db, 'sub_swap_offers', idsOf('swap')),
  ]);
  const subRequests = await rowsById<SubRequestRow>(db, 'sub_requests', [
    ...new Set([...idsOf('sub'), ...swapOffers.map((o) => o.sub_request_id)]),
  ]);
  const shiftIds = [
    ...new Set([
      ...shiftRequests.map((r) => r.shift_id),
      ...hoursChanges.map((r) => r.shift_id),
      ...subRequests.map((s) => s.shift_id),
      ...swapOffers.map((o) => o.offered_shift_id),
    ]),
  ];
  const shifts = await loadShifts(db, shiftIds);
  const selfShiftIds = new Set<string>();
  if (viewer.selfId && subRequests.length > 0) {
    const result = await db
      .from('shift_assignments')
      .select('shift_id')
      .eq('staff_id', viewer.selfId)
      .in(
        'shift_id',
        subRequests.map((s) => s.shift_id)
      );
    check(result, 'assignments');
    for (const row of (result.data ?? []) as { shift_id: string }[]) selfShiftIds.add(row.shift_id);
  }
  return planRequestDecisions(
    {
      staff,
      shifts,
      shiftRequests,
      hoursChanges,
      subRequests,
      swapOffers,
      selfShiftIds,
      today: todayEastern(),
    },
    viewer,
    input
  );
}

// --- Availability: time off and shift preferences ---

export interface AvailabilityContext {
  staff: RosterRow[];
  /** The entries named by id. */
  timeOff: TimeOffRow[];
  /** Entries that came in with a sub request still open; they leave with it. */
  subLinked: ReadonlySet<string>;
}

/** Weekday names or numbers (0 = Sunday) as the numbers the API takes. */
function daysInput(value: unknown): { ok: true; days: number[] } | Fail {
  if (!Array.isArray(value)) return fail('daysOfWeek must be a list of weekday names');
  const days: number[] = [];
  for (const raw of value) {
    const day = parseDayOfWeek(raw);
    if (day === null) return fail(`"${String(raw)}" is not a weekday`);
    days.push(day);
  }
  return { ok: true, days };
}

/** The time-off columns as describeTimeOff reads them, from parseTimeOffEntry's. */
function entryWhen(name: string, columns: Record<string, unknown>): string {
  return describeTimeOff(name, {
    kind: String(columns.kind),
    start_date: (columns.start_date as string | null) ?? null,
    end_date: (columns.end_date as string | null) ?? null,
    days_of_week: (columns.days_of_week as number[]) ?? [],
    starts_at: (columns.starts_at as string | null) ?? null,
    ends_at: (columns.ends_at as string | null) ?? null,
  });
}

const PREF_FIELDS = [
  ['targetHours', 'target_hours_per_week', 'target hours per week'],
  ['minShifts', 'min_shifts_per_week', 'minimum shifts per week'],
  ['preferredShifts', 'preferred_shifts_per_week', 'preferred shifts per week'],
  ['maxShifts', 'max_shifts_per_week', 'maximum shifts per week'],
  ['schedulingNotes', 'scheduling_notes', 'scheduling notes'],
] as const;

/**
 * Time off and preferences as the Availability page's own calls:
 *   addTimeOff     — a date or date range, or (with daysOfWeek) a weekly
 *                    pattern; all day unless startsAt and endsAt are given
 *   updateTimeOff  — by id (from get_availability); only what is given changes
 *   removeTimeOff  — by id
 *   setPreferences — target hours and shifts per week, scheduling notes; null clears one
 * Someone who does not manage the schedule may only change their own.
 */
export function planAvailabilityChanges(
  ctx: AvailabilityContext,
  viewer: ScheduleViewer,
  input: Record<string, unknown>
): Checked {
  const changes = listOf(input.changes, 'changes');
  if (!Array.isArray(changes)) return changes;
  if (!viewer.canManage && !viewer.selfId) {
    return fail(
      'No staff record matches this person’s login email, so they have no time off or preferences to change, and only schedule managers change other people’s'
    );
  }

  const nameOf = new Map(ctx.staff.map((s) => [s.id, s.display_name]));
  const entryById = new Map(ctx.timeOff.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const steps: ApplyStep[] = [];
  const details: string[] = [];

  /** The person a change is for: the asker unless a manager names someone. */
  const personFor = (raw: unknown, what: string): { ok: true; person: RosterRow } | Fail => {
    const found = pickPerson(ctx.staff, viewer, raw);
    if (!found.ok) return found;
    if (!viewer.canManage && found.person.id !== viewer.selfId) {
      return fail(
        `only schedule managers can change ${found.person.display_name}'s ${what}; this person changes only their own`
      );
    }
    return found;
  };

  /** A time-off entry this person may change, by id. */
  const entryFor = (id: unknown): { ok: true; entry: TimeOffRow } | Fail => {
    if (!isUuid(id)) return fail('id must be a time off id from get_availability');
    const entry = entryById.get(id);
    if (!entry || (!viewer.canManage && entry.staff_id !== viewer.selfId)) {
      return fail('there is no time off entry with that id this person can change');
    }
    if (seen.has(id)) return fail('that entry is changed twice; make it one change');
    seen.add(id);
    return { ok: true, entry };
  };

  for (const [index, change] of changes.entries()) {
    const bad = (error: string) => fail(`changes[${index}]: ${error}`);
    switch (change.op) {
      case 'addTimeOff': {
        const found = personFor(change.person, 'time off');
        if (!found.ok) return bad(found.error);
        let daysOfWeek: number[] | undefined;
        if (change.daysOfWeek !== undefined && change.daysOfWeek !== null) {
          const days = daysInput(change.daysOfWeek);
          if (!days.ok) return bad(days.error);
          daysOfWeek = days.days;
        }
        const kind = daysOfWeek && daysOfWeek.length > 0 ? 'recurring' : 'range';
        const body: Record<string, unknown> = {
          staffId: found.person.id,
          kind,
          startDate: change.startDate ?? null,
          endDate: change.endDate ?? null,
          ...(kind === 'recurring' ? { daysOfWeek } : {}),
          startsAt: change.startsAt ?? null,
          endsAt: change.endsAt ?? null,
          note: str(change.note),
          emergency: change.emergency === true,
        };
        const columns = parseTimeOffEntry(body);
        if (typeof columns === 'string') return bad(columns);
        steps.push({ method: 'POST', path: TIME_OFF_API, body });
        details.push(
          `Time off for ${entryWhen(found.person.display_name, columns)}${body.emergency ? ', emergency' : ''}${body.note ? `. Note: ${clip(String(body.note), 200)}` : ''}`
        );
        break;
      }
      case 'updateTimeOff': {
        const found = entryFor(change.id);
        if (!found.ok) return bad(found.error);
        const entry = found.entry;
        const name = nameOf.get(entry.staff_id) ?? 'Someone';
        let daysOfWeek = entry.days_of_week;
        if (change.daysOfWeek !== undefined && change.daysOfWeek !== null) {
          const days = daysInput(change.daysOfWeek);
          if (!days.ok) return bad(days.error);
          daysOfWeek = days.days;
        }
        const given = <T>(key: string, current: T): unknown =>
          change[key] !== undefined ? change[key] : current;
        const kind = daysOfWeek.length > 0 ? 'recurring' : 'range';
        const body: Record<string, unknown> = {
          id: entry.id,
          staffId: entry.staff_id,
          kind,
          startDate: given('startDate', entry.start_date),
          endDate: given('endDate', entry.end_date),
          ...(kind === 'recurring' ? { daysOfWeek } : {}),
          startsAt: given('startsAt', entry.starts_at ? hhmm(entry.starts_at) : null),
          endsAt: given('endsAt', entry.ends_at ? hhmm(entry.ends_at) : null),
          note: change.note !== undefined ? str(change.note) : (entry.note ?? ''),
          emergency: typeof change.emergency === 'boolean' ? change.emergency : entry.is_emergency,
        };
        const columns = parseTimeOffEntry(body);
        if (typeof columns === 'string') return bad(columns);
        const time = (value: unknown) => (typeof value === 'string' ? hhmm(value) : null);
        const same =
          columns.kind === entry.kind &&
          columns.start_date === entry.start_date &&
          columns.end_date === entry.end_date &&
          JSON.stringify(columns.days_of_week) === JSON.stringify([...entry.days_of_week].sort()) &&
          time(columns.starts_at) === time(entry.starts_at) &&
          time(columns.ends_at) === time(entry.ends_at) &&
          columns.note === entry.note &&
          columns.is_emergency === entry.is_emergency;
        if (same) return bad('that would not change the entry');
        steps.push({ method: 'PATCH', path: TIME_OFF_API, body });
        details.push(
          `Change time off for ${entryWhen(name, columns)}${columns.is_emergency ? ', emergency' : ''} (was ${describeTimeOff(name, entry).slice(name.length + 2)})${columns.note && columns.note !== entry.note ? `. Note: ${clip(String(columns.note), 200)}` : ''}`
        );
        break;
      }
      case 'removeTimeOff': {
        const found = entryFor(change.id);
        if (!found.ok) return bad(found.error);
        const entry = found.entry;
        if (ctx.subLinked.has(entry.id)) {
          return bad(
            'that time off came in with a sub request that is still open; cancel the sub request and it goes with it'
          );
        }
        steps.push({ method: 'DELETE', path: TIME_OFF_API, query: { id: entry.id }, body: {} });
        details.push(
          `Remove time off for ${describeTimeOff(nameOf.get(entry.staff_id) ?? 'Someone', entry)}`
        );
        break;
      }
      case 'setPreferences': {
        const found = personFor(change.person, 'preferences');
        if (!found.ok) return bad(found.error);
        const person = found.person;
        if (seen.has(person.id))
          return bad(`${person.display_name}'s preferences are set twice; make it one change`);
        seen.add(person.id);
        const body: Record<string, unknown> = { id: person.id };
        for (const [key] of PREF_FIELDS) {
          if (change[key] !== undefined) body[key] = change[key];
        }
        const current = person as ShiftPrefs;
        const fields = parseShiftPrefs(body, current);
        if ('error' in fields) return bad(String(fields.error));
        const parts: string[] = [];
        for (const [key, column, label] of PREF_FIELDS) {
          const next = (fields as Partial<ShiftPrefs>)[column];
          if (next === undefined) continue;
          if (next === (current[column] ?? null)) {
            delete body[key];
            continue;
          }
          parts.push(
            next === null
              ? `clear ${label}`
              : `${label}: ${typeof next === 'string' ? clip(next, 200) : next}${current[column] != null && typeof next !== 'string' ? ` (was ${current[column]})` : ''}`
          );
        }
        if (parts.length === 0) return bad('that would not change their preferences');
        steps.push({ method: 'PATCH', path: STAFF_PREFS_API, body });
        details.push(`${person.display_name}'s preferences: ${parts.join('; ')}`);
        break;
      }
      default:
        return bad('op must be addTimeOff, updateTimeOff, removeTimeOff or setPreferences');
    }
  }

  return planOf(details, steps, 'time off and preference changes', {
    label: 'Availability',
    href: AVAILABILITY_HREF,
  });
}

/** Enter time off and shift preferences; anyone with the Schedule page for themselves, managers for anyone. */
export async function checkAvailabilityChange(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: Record<string, unknown>
): Promise<Checked> {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  const ids = idsIn(input.changes, 'id');
  const timeOff = await rowsById<TimeOffRow>(db, 'time_off', ids);
  const subLinked = new Set<string>();
  if (timeOff.length > 0) {
    const result = await db
      .from('sub_requests')
      .select('time_off_id')
      .eq('status', 'open')
      .in(
        'time_off_id',
        timeOff.map((t) => t.id)
      );
    check(result, 'sub requests');
    for (const row of (result.data ?? []) as { time_off_id: string | null }[]) {
      if (row.time_off_id) subLinked.add(row.time_off_id);
    }
  }
  return planAvailabilityChanges({ staff, timeOff, subLinked }, viewer, input);
}
