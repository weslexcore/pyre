// Reads only an artifact's page makes (lib/pyre-agent/artifact-data): the
// floor's own records, which Pyre Agent reads in a conversation straight
// from the database in the agents app (agent/lib/knowledge logs.ts, sops.ts,
// schedule.ts there) and a page cannot. Each is the same read by the same
// rules as that tool and as the dashboard page it mirrors: the page grant,
// the "shared plus your own" split on shift notes, reporter-level incident
// reports, and the SOP grants. They are not in AGENT_READS, so the agent's
// own tools and its scope are unchanged.
//
// What never leaves: emails (roster names instead), pay, and the people
// fields of an incident report (who was hurt, witnesses, contacts).
// Server-only.

import {
  addDays,
  assignmentHours,
  DOW_LABELS,
  type ShiftAssignmentRow,
  type ShiftRow,
  type SubRequestRow,
  todayEastern,
  utcToEastern,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, hasIncidentsManage, SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import type { DashboardAccess } from '@/lib/auth/access';
import { visibleNotesFilter } from '@/lib/shift-notes/access';
import { getPeopleNames } from '@/lib/sops/people';
import { getSopRole } from '@/lib/sops/role';
import type { AgentRead, AgentReader, ReadError } from './types';

const WATER_HREF = '/admin/water';
const INCIDENTS_HREF = '/admin/incidents';
const SCHEDULE_HREF = '/admin/schedule';
const SOPS_HREF = '/admin/sops';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (value: unknown): string | null =>
  typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value))
    ? value
    : null;

/** A whole number from untrusted input, within bounds. */
export function boundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(Math.max(Math.trunc(n), min), max)
    : fallback;
}

/** "2026-11-30 18:05" on the studio's clock. */
function stamp(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  const { date, minutes } = utcToEastern(iso);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${date} ${hh}:${mm}`;
}

function check<T>(result: { data: T | null; error: { message: string } | null }): T | null {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

// --- The cold tub water log ---

interface WaterTestRow {
  id: string;
  tub: string;
  entry_type: string;
  ta_ppm: number | null;
  ph: number | null;
  free_chlorine_ppm: number | null;
  combined_chlorine_ppm: number | null;
  salt_ppm: number | null;
  test_method: string | null;
  filter_action: string | null;
  doses: { chemical?: string; grams?: number; reason?: string; recommended_grams?: number }[];
  notes: string | null;
  created_at: string;
}

async function waterLog(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const days = boundedInt(input.days, 30, 1, 365);
  const limit = boundedInt(input.limit, 50, 1, 300);
  const plunges = (check(await db.from('cold_plunges').select('id, name, gallons, archived')) ??
    []) as { id: string; name: string; gallons: number; archived: boolean }[];
  let tubId: string | null = null;
  if (typeof input.tub === 'string' && input.tub.trim()) {
    const wanted = input.tub.trim().toLowerCase();
    const match = plunges.find((p) => p.id === wanted || p.name.toLowerCase() === wanted);
    if (!match) {
      return {
        error: `No plunge called "${input.tub}". Plunges: ${plunges.map((p) => p.name).join(', ')}.`,
      };
    }
    tubId = match.id;
  }
  let query = db
    .from('water_tests')
    .select(
      'id, tub, entry_type, ta_ppm, ph, free_chlorine_ppm, combined_chlorine_ppm, salt_ppm, test_method, filter_action, doses, notes, created_at'
    )
    .gte('created_at', new Date(Date.now() - days * 86_400_000).toISOString())
    .order('created_at', { ascending: false })
    .limit(limit);
  if (tubId) query = query.eq('tub', tubId);
  const rows = (check(await query) ?? []) as WaterTestRow[];
  const nameOf = (id: string) => plunges.find((p) => p.id === id)?.name ?? id;
  return {
    url: WATER_HREF,
    windowDays: days,
    plunges: plunges.map((p) => ({ name: p.name, gallons: p.gallons, archived: p.archived })),
    count: rows.length,
    entries: rows.map((row) => ({
      id: row.id,
      recordedAt: stamp(row.created_at),
      tub: nameOf(row.tub),
      entryType: row.entry_type,
      filterAction: row.filter_action,
      readings: {
        taPpm: row.ta_ppm,
        ph: row.ph,
        freeChlorinePpm: row.free_chlorine_ppm,
        combinedChlorinePpm: row.combined_chlorine_ppm,
        saltPpm: row.salt_ppm,
        testMethod: row.test_method,
      },
      doses: (row.doses ?? []).map((d) => ({
        chemical: d.chemical ?? null,
        grams: d.grams ?? null,
        recommendedGrams: d.recommended_grams ?? null,
        reason: d.reason ?? null,
      })),
      notes: row.notes,
    })),
  };
}

// --- Shift notes ---

async function shiftNotes(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const limit = boundedInt(input.limit, 20, 1, 100);
  const from = dateOf(input.from);
  const to = dateOf(input.to);
  let query = db
    .from('shift_notes')
    .select('id, note_date, body, author_email, status, created_at')
    .order('note_date', { ascending: false })
    .order('created_at', { ascending: true })
    .limit(limit);
  if (from) query = query.gte('note_date', from);
  if (to) query = query.lte('note_date', to);
  // Admins read every note; everyone else the shared ones plus their own.
  if (!reader.access.isAdmin) query = query.or(visibleNotesFilter(reader.email));
  const rows = (check(await query) ?? []) as {
    id: string;
    note_date: string;
    body: string;
    author_email: string;
    status: string;
    created_at: string;
  }[];
  const names = await getPeopleNames(rows.map((row) => row.author_email));
  return {
    url: SHIFT_NOTES_HREF,
    count: rows.length,
    notes: rows.map((row) => ({
      id: row.id,
      url: `${SHIFT_NOTES_HREF}?note=${row.id}`,
      shiftDate: row.note_date,
      writtenAt: stamp(row.created_at),
      author: names[row.author_email.trim().toLowerCase()] ?? 'a staff member',
      status: row.status,
      body: row.body,
    })),
  };
}

// --- Incident reports ---

const INCIDENT_LIST_COLUMNS =
  'id, reference, status, category, severity, occurred_at, area, follow_up_required, resolved_at, reported_by';
const INCIDENT_COLUMNS = `${INCIDENT_LIST_COLUMNS}, area_detail, description, immediate_actions, first_aid_given, ems_called, transported_to_hospital, contributing_factors, equipment_involved, sauna_temp_f, water_temp_f, follow_up_notes, corrective_actions, resolution_notes, reported_at`;

type IncidentRow = Record<string, unknown> & {
  id: string;
  reference: string;
  occurred_at: string;
  reported_by: string;
  resolved_at: string | null;
};

function incidentLine(row: IncidentRow) {
  return {
    reference: row.reference,
    url: `${INCIDENTS_HREF}/${row.id}`,
    status: row.status,
    category: row.category,
    severity: row.severity,
    occurredAt: stamp(row.occurred_at),
    occurredOn: utcToEastern(row.occurred_at).date,
    area: row.area,
    followUpRequired: row.follow_up_required,
    resolvedAt: stamp(row.resolved_at),
  };
}

/** The log, or one report by reference: the narrative, never the people in it. */
async function incidents(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  // incidents:manage reads the whole log; a plain page grant only what they filed.
  const all = hasIncidentsManage(reader.access);
  const reference = typeof input.reference === 'string' ? input.reference.trim().toUpperCase() : '';
  if (reference) {
    let one = db
      .from('incidents')
      .select(INCIDENT_COLUMNS)
      .eq('reference', reference)
      .neq('status', 'voided');
    if (!all) one = one.eq('reported_by', reader.email);
    const row = check(await one.maybeSingle()) as IncidentRow | null;
    if (!row) return { error: `No incident ${reference}`, status: 404 };
    return {
      incident: {
        ...incidentLine(row),
        areaDetail: row.area_detail,
        description: row.description,
        immediateActions: row.immediate_actions,
        response: {
          firstAidGiven: row.first_aid_given,
          emsCalled: row.ems_called,
          transportedToHospital: row.transported_to_hospital,
        },
        contributingFactors: row.contributing_factors,
        equipmentInvolved: row.equipment_involved,
        saunaTempF: row.sauna_temp_f,
        waterTempF: row.water_temp_f,
        followUpNotes: row.follow_up_notes,
        correctiveActions: row.corrective_actions,
        resolutionNotes: row.resolution_notes,
        reportedAt: stamp(row.reported_at as string),
      },
    };
  }
  const limit = boundedInt(input.limit, 50, 1, 300);
  const from = dateOf(input.from);
  const to = dateOf(input.to);
  let query = db
    .from('incidents')
    .select(INCIDENT_LIST_COLUMNS)
    .neq('status', 'voided')
    .order('occurred_at', { ascending: false })
    .limit(limit);
  if (!all) query = query.eq('reported_by', reader.email);
  if (from) query = query.gte('occurred_at', `${from}T00:00:00Z`);
  if (to) query = query.lt('occurred_at', `${addDays(to, 1)}T05:00:00Z`);
  const rows = (check(await query) ?? []) as unknown as IncidentRow[];
  return {
    url: INCIDENTS_HREF,
    scope: all ? 'all' : 'mine',
    count: rows.length,
    incidents: rows.map(incidentLine),
  };
}

// --- SOPs ---

interface SopRow {
  slug: string;
  title: string;
  category: string;
  content_md: string;
  archived: boolean;
  view_roles: string[];
  edit_roles: string[];
  view_emails: string[];
  edit_emails: string[];
  current_version: number;
  updated_at: string;
}

const SOP_COLUMNS =
  'slug, title, category, content_md, archived, view_roles, edit_roles, view_emails, edit_emails, sort_order, current_version, updated_at';

/** The dashboard's rule: admins read all, others need their role or email on a live document. */
export function canReadSop(role: string, email: string, sop: SopRow): boolean {
  if (role === 'admin') return true;
  if (sop.archived) return false;
  if (sop.view_roles.includes(role) || sop.edit_roles.includes(role)) return true;
  return email.length > 0 && (sop.view_emails.includes(email) || sop.edit_emails.includes(email));
}

/** The library, or one document's markdown by slug. */
async function sops(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const role = await getSopRole(reader.email, reader.access);
  const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
  if (slug) {
    const sop = check(
      await db.from('sops').select(SOP_COLUMNS).eq('slug', slug).maybeSingle()
    ) as SopRow | null;
    if (!sop || !canReadSop(role, reader.email, sop)) {
      return { error: `No SOP with slug "${slug}"`, status: 404 };
    }
    return {
      slug: sop.slug,
      title: sop.title,
      category: sop.category,
      archived: sop.archived,
      version: sop.current_version,
      updatedAt: sop.updated_at.slice(0, 10),
      url: `${SOPS_HREF}/${sop.slug}`,
      markdown: sop.content_md,
    };
  }
  const rows = (check(
    await db.from('sops').select(SOP_COLUMNS).order('category').order('sort_order').order('title')
  ) ?? []) as SopRow[];
  const visible = rows.filter((sop) => canReadSop(role, reader.email, sop));
  return {
    url: SOPS_HREF,
    count: visible.length,
    documents: visible.map((sop) => ({
      slug: sop.slug,
      title: sop.title,
      category: sop.category,
      archived: sop.archived,
      version: sop.current_version,
      updatedAt: sop.updated_at.slice(0, 10),
      url: `${SOPS_HREF}/${sop.slug}`,
    })),
  };
}

// --- The schedule: shifts, crews, the roster ---

interface RosterRow {
  id: string;
  display_name: string;
  is_founder: boolean;
  is_shift_lead: boolean;
  active: boolean;
}

const clock = (time: string) => time.slice(0, 5);
const round1 = (n: number) => Math.round(n * 10) / 10;

async function roster(db: SupabaseClient): Promise<RosterRow[]> {
  return (check(
    await db.from('staff').select('id, display_name, is_founder, is_shift_lead, active')
  ) ?? []) as RosterRow[];
}

/** Every confirmed shift in a window with its crew: names and hours, never pay. */
async function shifts(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const today = todayEastern();
  let from = dateOf(input.from);
  let to = dateOf(input.to);
  if (!from && !to) from = today;
  if (from && !to) to = addDays(from, 27);
  if (!from && to) from = addDays(to, -27);
  if ((from as string) > (to as string)) [from, to] = [to, from];
  if ((to as string) > addDays(from as string, 365)) to = addDays(from as string, 365);
  const limit = boundedInt(input.limit, 100, 1, 400);

  const [staff, shiftData] = await Promise.all([
    roster(db),
    db
      .from('shifts')
      .select('*')
      .gte('shift_date', from as string)
      .lte('shift_date', to as string)
      .eq('is_draft', false)
      .order('shift_date')
      .order('starts_at'),
  ]);
  const shiftRows = (check(shiftData) ?? []) as ShiftRow[];
  const ids = shiftRows.map((s) => s.id);
  let assignments: ShiftAssignmentRow[] = [];
  let subs: SubRequestRow[] = [];
  if (ids.length > 0) {
    const [a, s] = await Promise.all([
      db.from('shift_assignments').select('*').in('shift_id', ids).eq('is_draft', false),
      db.from('sub_requests').select('*').in('shift_id', ids).eq('status', 'open'),
    ]);
    assignments = (check(a) ?? []) as ShiftAssignmentRow[];
    subs = (check(s) ?? []) as SubRequestRow[];
  }
  const nameOf = new Map(staff.map((s) => [s.id, s.display_name]));
  const byShift = new Map<string, ShiftAssignmentRow[]>();
  for (const a of assignments) byShift.set(a.shift_id, [...(byShift.get(a.shift_id) ?? []), a]);
  const hoursByPerson = new Map<string, { hours: number; shifts: number }>();
  const shaped = shiftRows.map((shift) => {
    const crew = (byShift.get(shift.id) ?? [])
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((a) => {
        const name = nameOf.get(a.staff_id) ?? 'Unknown';
        const hours = round1(assignmentHours(a.starts_at, a.ends_at));
        if (shift.status === 'active') {
          const sum = hoursByPerson.get(name) ?? { hours: 0, shifts: 0 };
          hoursByPerson.set(name, { hours: sum.hours + hours, shifts: sum.shifts + 1 });
        }
        return {
          name,
          duties: a.duties,
          startsAt: clock(a.starts_at),
          endsAt: clock(a.ends_at),
          hours,
        };
      });
    return {
      shiftId: shift.id,
      date: shift.shift_date,
      weekday: DOW_LABELS[new Date(`${shift.shift_date}T00:00:00Z`).getUTCDay()],
      label: shift.label,
      startsAt: clock(shift.starts_at),
      endsAt: clock(shift.ends_at),
      status: shift.status,
      staffNeeded: shift.staff_needed,
      openSpots: Math.max(0, shift.staff_needed - crew.length),
      notes: shift.notes,
      url: `${SCHEDULE_HREF}?date=${shift.shift_date}&shift=${shift.id}`,
      crew,
      onCall: shift.on_call_staff_id ? (nameOf.get(shift.on_call_staff_id) ?? 'Unknown') : null,
    };
  });
  return {
    today,
    window: { from, to },
    url: SCHEDULE_HREF,
    count: shaped.length,
    truncated: shaped.length > limit,
    shifts: shaped.slice(0, limit),
    // From every shift in the window, not only the ones returned.
    hoursByPerson: [...hoursByPerson.entries()]
      .map(([name, sum]) => ({ name, hours: round1(sum.hours), shifts: sum.shifts }))
      .sort((a, b) => b.hours - a.hours),
    openSubRequests: subs.map((r) => ({
      shiftId: r.shift_id,
      requestedBy: nameOf.get(r.requester_staff_id) ?? 'Unknown',
      startsAt: clock(r.starts_at),
      endsAt: clock(r.ends_at),
    })),
  };
}

/** Who is on the roster: names and whether they lead shifts. No emails, no pay. */
async function staff(db: SupabaseClient): Promise<Record<string, unknown>> {
  const rows = await roster(db);
  const people = rows
    .map((row) => ({
      name: row.display_name,
      shiftLead: row.is_shift_lead || row.is_founder,
      active: row.active,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { count: people.length, active: people.filter((p) => p.active).length, staff: people };
}

const holds = (href: string) => (access: DashboardAccess) => canViewPage(access, href);
const lacks = (page: string, what: string) =>
  `The artifact's owner does not hold the ${page} page, so ${what} cannot be shown here`;

export const FLOOR_READS: Record<string, AgentRead> = {
  water_log: {
    canRead: holds(WATER_HREF),
    noAccess: lacks('Cold Tub Water Log', 'the water log'),
    read: waterLog,
  },
  shift_notes: {
    canRead: holds(SHIFT_NOTES_HREF),
    noAccess: lacks('Shift Notes', 'shift notes'),
    read: shiftNotes,
  },
  incidents: {
    canRead: (access) => hasIncidentsManage(access) || canViewPage(access, INCIDENTS_HREF),
    noAccess: lacks('Incident Reports', 'incident reports'),
    read: incidents,
  },
  sops: { canRead: holds(SOPS_HREF), noAccess: lacks('SOPs', 'the SOP library'), read: sops },
  shifts: {
    canRead: holds(SCHEDULE_HREF),
    noAccess: lacks('Schedule', 'the schedule'),
    read: shifts,
  },
  staff: { canRead: holds(SCHEDULE_HREF), noAccess: lacks('Schedule', 'the roster'), read: staff },
};
