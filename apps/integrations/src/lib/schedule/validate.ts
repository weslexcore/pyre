// Shared field validation for shifts and assignments — used by the admin
// routes (cookie-authed edits) AND the agent proposals endpoint, so an
// AI-drafted shift passes exactly the same rules as a hand-entered one.

import {
  type DutyCatalog,
  type DutyTraining,
  formatDutyList,
  isShiftDuty,
  MAX_SHIFT_MIN,
  normalizeDuties,
  timeToMinutes,
  untrainedDuties,
} from '@pyre/schedule-core';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/**
 * Validate shift fields present on `body` (camelCase API names) into snake
 * case columns. Returns the columns, or an error message string.
 */
export function parseShiftFields(body: Record<string, unknown>): Record<string, unknown> | string {
  const fields: Record<string, unknown> = {};

  if (body.shiftDate !== undefined) {
    if (typeof body.shiftDate !== 'string' || !DATE_RE.test(body.shiftDate)) {
      return 'shiftDate must be YYYY-MM-DD';
    }
    fields.shift_date = body.shiftDate;
  }
  if (body.label !== undefined) {
    if (typeof body.label !== 'string' || !body.label.trim() || body.label.length > 40) {
      return 'label must be 1-40 characters';
    }
    fields.label = body.label.trim();
  }
  for (const [key, column] of [
    ['startsAt', 'starts_at'],
    ['endsAt', 'ends_at'],
  ] as const) {
    const value = body[key];
    if (value !== undefined) {
      if (typeof value !== 'string' || !TIME_RE.test(value)) return `${key} must be HH:MM`;
      fields[column] = value;
    }
  }
  if (body.staffNeeded !== undefined) {
    const n = body.staffNeeded;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 20) {
      return 'staffNeeded must be an integer between 0 and 20';
    }
    fields.staff_needed = n;
  }
  if (body.needsShiftLead !== undefined) {
    if (typeof body.needsShiftLead !== 'boolean') return 'needsShiftLead must be true or false';
    fields.needs_shift_lead = body.needsShiftLead;
  }
  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== 'string') return 'notes must be a string';
    fields.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null;
  }
  if (body.status !== undefined) {
    if (body.status !== 'active' && body.status !== 'cancelled') {
      return "status must be 'active' or 'cancelled'";
    }
    fields.status = body.status;
  }

  if (typeof fields.starts_at === 'string' && typeof fields.ends_at === 'string') {
    const error = checkShiftWindow(fields.starts_at, fields.ends_at);
    if (error) return error;
  }

  return fields;
}

/**
 * The cross-field rules on a shift window: it runs forward, and no single
 * shift is longer than eight hours — a longer stretch is two shifts. Called
 * by parseShiftFields when both times arrive together, and by the PATCH
 * route when only one side changes. Returns the error message, or null.
 */
export function checkShiftWindow(startsAt: string, endsAt: string): string | null {
  if (endsAt.slice(0, 5) <= startsAt.slice(0, 5)) return 'endsAt must be after startsAt';
  if (timeToMinutes(endsAt) - timeToMinutes(startsAt) > MAX_SHIFT_MIN) {
    return `A shift can run at most ${MAX_SHIFT_MIN / 60} hours — split a longer one into two shifts`;
  }
  return null;
}

/**
 * Validate assignment time/duties/notes fields. Same contract as
 * parseShiftFields. Duties are checked against the admin-edited catalog
 * (loadDutyCatalog): a live duty is always accepted, an archived one only if
 * the assignment already `held` it — retiring a duty stops new assignments
 * without making old ones unsaveable. Off-shift duties are assigned per day
 * in duty_assignments, not on a shift — but, like an archived one, a duty
 * held from before it moved off-shift can stay. Training is checked
 * separately (trainingError), since it depends on who the assignment is for.
 */
export function parseAssignmentFields(
  body: Record<string, unknown>,
  catalog: DutyCatalog,
  held: readonly string[] = []
): Record<string, unknown> | string {
  const fields: Record<string, unknown> = {};
  for (const [key, column] of [
    ['startsAt', 'starts_at'],
    ['endsAt', 'ends_at'],
  ] as const) {
    const value = body[key];
    if (value !== undefined) {
      if (typeof value !== 'string' || !TIME_RE.test(value)) return `${key} must be HH:MM`;
      fields[column] = value;
    }
  }
  // Duties are a set, not a scalar: sending them at all replaces the whole
  // set (an empty array clears them). Normalising here — dedupe and canonical
  // phase order — keeps the stored array stable however it was clicked or
  // drafted, since there's no database constraint on the array to do either.
  if (body.duties !== undefined) {
    if (!Array.isArray(body.duties)) return 'duties must be an array';
    const shiftCatalog = catalog.filter(isShiftDuty);
    const allowed = new Set([
      ...shiftCatalog.filter((d) => !d.archived).map((d) => d.key),
      ...catalog.filter((d) => held.includes(d.key)).map((d) => d.key),
    ]);
    const unknown = body.duties.find((d) => typeof d !== 'string' || !allowed.has(d));
    if (unknown !== undefined) {
      const live = shiftCatalog.filter((d) => !d.archived).map((d) => d.key);
      return `duties must each be one of: ${live.join(', ')}`;
    }
    fields.duties = normalizeDuties(catalog, body.duties as string[]);
  }
  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== 'string') return 'notes must be a string';
    fields.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null;
  }
  return fields;
}

/**
 * Why `name` can't be given `duties`: the ones requiring training they
 * aren't trained on, leaving out any they already `held` (those stay, like
 * an archived duty, and the board flags them). Null when every one is fine.
 */
export function trainingError(
  catalog: DutyCatalog,
  training: DutyTraining,
  staffId: string,
  name: string,
  duties: readonly string[],
  held: readonly string[] = []
): string | null {
  const untrained = untrainedDuties(catalog, training, staffId, duties, held);
  if (untrained.length === 0) return null;
  return `${name} isn't trained on ${formatDutyList(catalog, untrained)}. Mark them trained on the Duties tab first.`;
}
