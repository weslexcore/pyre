// The shape of a time-off entry as the API takes it (camelCase), checked into
// table columns. Shared by /api/admin/schedule-time-off and by Pyre Agent's
// time-off proposals (lib/pyre-agent/schedule-edits), so an entry the agent
// proposes passes exactly the rules a hand-entered one does.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/**
 * Validate the full entry shape (both POST and PATCH send it whole — the edit
 * form always submits every field). Returns the row columns, or an error
 * message string.
 */
export function parseTimeOffEntry(body: Record<string, unknown>): Record<string, unknown> | string {
  const staffId = body.staffId;
  if (typeof staffId !== 'string' || !staffId) return 'staffId is required';

  const kind = body.kind;
  if (kind !== 'range' && kind !== 'recurring') return "kind must be 'range' or 'recurring'";

  let startDate = body.startDate ?? null;
  let endDate = body.endDate ?? null;
  for (const [name, value] of [
    ['startDate', startDate],
    ['endDate', endDate],
  ] as const) {
    if (value != null && (typeof value !== 'string' || !DATE_RE.test(value))) {
      return `${name} must be YYYY-MM-DD`;
    }
  }
  if (kind === 'range') {
    // A single-day entry can arrive with only one of the dates filled (the
    // form leaves the other to default) — mirror the one that's present.
    if (startDate && !endDate) endDate = startDate;
    if (endDate && !startDate) startDate = endDate;
    if (!startDate || !endDate) return 'A range entry needs a date';
  }
  if (startDate && endDate && (endDate as string) < (startDate as string)) {
    return 'endDate must not be before startDate';
  }

  let daysOfWeek: number[] = [];
  if (kind === 'recurring') {
    const raw = body.daysOfWeek;
    if (
      !Array.isArray(raw) ||
      raw.length === 0 ||
      raw.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)
    ) {
      return 'A recurring entry needs daysOfWeek as integers 0 (Sun) – 6 (Sat)';
    }
    daysOfWeek = [...new Set(raw as number[])].sort();
  }

  const startsAt = body.startsAt ?? null;
  const endsAt = body.endsAt ?? null;
  for (const [name, value] of [
    ['startsAt', startsAt],
    ['endsAt', endsAt],
  ] as const) {
    if (value != null && (typeof value !== 'string' || !TIME_RE.test(value))) {
      return `${name} must be HH:MM`;
    }
  }
  if ((startsAt == null) !== (endsAt == null)) {
    return 'startsAt and endsAt must be provided together (or neither)';
  }
  if (startsAt && endsAt && (endsAt as string).slice(0, 5) <= (startsAt as string).slice(0, 5)) {
    return 'endsAt must be after startsAt';
  }

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  const emergency = body.emergency ?? false;
  if (typeof emergency !== 'boolean') return 'emergency must be a boolean';

  return {
    staff_id: staffId,
    kind,
    start_date: startDate,
    end_date: endDate,
    days_of_week: daysOfWeek,
    starts_at: startsAt,
    ends_at: endsAt,
    note: note || null,
    is_emergency: emergency,
  };
}
