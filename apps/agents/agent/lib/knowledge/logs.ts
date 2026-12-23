// Structured log reads for the knowledge assistant: the cold tub water log,
// shift notes, and one incident report. Each is gated by the asker's scope
// exactly as the dashboard gates the page (see lib/role.ts), and incident
// reads return the narrative only — never the people fields.

import { getDb } from '../db';
import { type KnowledgeScope, switchedOffError } from '../role';
import {
  incidentUrl,
  SHIFT_NOTES_URL_PATH,
  shiftNoteUrl,
  siteUrl,
  WATER_LOG_URL_PATH,
} from './urls';

const EASTERN = 'America/New_York';

function easternDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: EASTERN });
}

function easternDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: EASTERN,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

interface WaterTestRow {
  id: string;
  /** The plunge (cold_plunges.id). */
  tub: string;
  entry_type: 'test' | 'shock' | 'refill' | 'filter';
  ta_ppm: number | null;
  ph: number | null;
  free_chlorine_ppm: number | null;
  combined_chlorine_ppm: number | null;
  salt_ppm: number | null;
  test_method: string | null;
  /** 'rinsed' | 'changed' on a filter-service entry; null on every other. */
  filter_action: string | null;
  doses: Array<{ chemical?: string; grams?: number; reason?: string; recommended_grams?: number }>;
  notes: string | null;
  recorded_by: string;
  created_at: string;
}

export interface WaterLogInput {
  /** A plunge's name or id ("Left", "garden-plunge"). */
  tub?: string;
  days?: number;
  limit?: number;
}

/** Recent cold tub water log entries, newest first. */
export async function getWaterLog(scope: KnowledgeScope, input: WaterLogInput) {
  if (!scope.water) {
    return {
      available: false as const,
      error:
        switchedOffError(scope, 'water') ??
        'This staff member does not hold the Cold Tub Water Log page, so the water log is not available to them.',
    };
  }
  const days = Math.min(Math.max(input.days ?? 30, 1), 365);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  // Plunges are configured on /admin/water/plunges; match the one asked for
  // by name or id, case-insensitively.
  const { data: plungeRows, error: plungeError } = await getDb()
    .from('cold_plunges')
    .select('id, name, gallons, archived');
  if (plungeError) throw new Error(plungeError.message);
  const plunges = (plungeRows ?? []) as Array<{
    id: string;
    name: string;
    gallons: number;
    archived: boolean;
  }>;
  let tubId: string | null = null;
  if (input.tub) {
    const wanted = input.tub.trim().toLowerCase();
    const match = plunges.find((p) => p.id === wanted || p.name.toLowerCase() === wanted);
    if (!match) {
      return {
        available: true as const,
        error: `No plunge called "${input.tub}". Plunges: ${plunges.map((p) => p.name).join(', ')}.`,
      };
    }
    tubId = match.id;
  }
  const nameOf = (id: string) => plunges.find((p) => p.id === id)?.name ?? id;

  let query = getDb()
    .from('water_tests')
    .select(
      'id, tub, entry_type, ta_ppm, ph, free_chlorine_ppm, combined_chlorine_ppm, salt_ppm, test_method, filter_action, doses, notes, recorded_by, created_at'
    )
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (tubId) query = query.eq('tub', tubId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as WaterTestRow[];
  return {
    available: true as const,
    url: siteUrl(WATER_LOG_URL_PATH),
    windowDays: days,
    plunges: plunges.map((p) => ({ name: p.name, gallons: p.gallons, archived: p.archived })),
    count: rows.length,
    entries: rows.map((row) => ({
      id: row.id,
      recordedAt: easternDateTime(row.created_at),
      tub: nameOf(row.tub),
      entryType: row.entry_type,
      // Only ever set on a filter entry — what was done to the cartridge.
      filterAction: row.filter_action,
      readings: {
        taPpm: row.ta_ppm,
        ph: row.ph,
        freeChlorinePpm: row.free_chlorine_ppm,
        combinedChlorinePpm: row.combined_chlorine_ppm,
        saltPpm: row.salt_ppm,
        testMethod: row.test_method,
      },
      doses: row.doses.map((d) => ({
        chemical: d.chemical ?? null,
        grams: d.grams ?? null,
        recommendedGrams: d.recommended_grams ?? null,
        reason: d.reason ?? null,
      })),
      notes: row.notes,
    })),
  };
}

interface ShiftNoteRow {
  id: string;
  note_date: string;
  body: string;
  author_email: string;
  /** Admin triage: open (untriaged), todo (follow-up owned), resolved. */
  status: 'open' | 'todo' | 'resolved';
  created_at: string;
}

export interface ShiftNotesInput {
  from?: string;
  to?: string;
  limit?: number;
}

/**
 * Shift notes in a date window, newest shift first. Admins read all; everyone
 * else reads the shared notes plus their own admin-only ones.
 */
export async function getShiftNotes(scope: KnowledgeScope, input: ShiftNotesInput) {
  if (!scope.shiftNotes) {
    return {
      available: false as const,
      error:
        switchedOffError(scope, 'shift_notes') ??
        'This staff member does not hold the Shift Notes page, so shift notes are not available to them.',
    };
  }
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  let query = getDb()
    .from('shift_notes')
    .select('id, note_date, body, author_email, status, created_at')
    .order('note_date', { ascending: false })
    .order('created_at', { ascending: true })
    .limit(limit);
  if (input.from) query = query.gte('note_date', input.from);
  if (input.to) query = query.lte('note_date', input.to);
  if (scope.shiftNotes === 'mine') {
    // Mirrors visibleNotesFilter in apps/integrations lib/shift-notes/access:
    // an email that can't be quoted as a PostgREST value matches no author.
    query = query.or(
      !scope.email || /["\\,()]/.test(scope.email)
        ? 'admin_only.eq.false'
        : `admin_only.eq.false,author_email.eq."${scope.email}"`
    );
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as ShiftNoteRow[];
  const files = await noteAttachments(rows.map((row) => row.id));
  return {
    available: true as const,
    scope: scope.shiftNotes,
    url: siteUrl(SHIFT_NOTES_URL_PATH),
    count: rows.length,
    notes: rows.map((row) => ({
      id: row.id,
      url: shiftNoteUrl(row.id),
      shiftDate: row.note_date,
      writtenAt: easternDateTime(row.created_at),
      author: row.author_email,
      status: row.status,
      body: row.body,
      ...(files.has(row.id) ? { attachments: files.get(row.id) } : {}),
    })),
  };
}

/** A file on a shift note, as the agent is told of it: look_at_media opens it. */
export interface NoteAttachment {
  mediaId: string;
  kind: string;
  fileName: string;
}

/** The photos, videos and documents on these notes, in upload order, by note id. */
export async function noteAttachments(noteIds: string[]): Promise<Map<string, NoteAttachment[]>> {
  const out = new Map<string, NoteAttachment[]>();
  if (noteIds.length === 0) return out;
  const { data, error } = await getDb()
    .from('shift_note_attachments')
    .select('id, note_id, kind, file_name, created_at')
    .in('note_id', noteIds)
    .order('created_at', { ascending: true });
  // The notes still read without their files.
  if (error) return out;
  for (const row of (data ?? []) as { id: string; note_id: string; kind: string; file_name: string }[]) {
    const list = out.get(row.note_id) ?? [];
    list.push({ mediaId: row.id, kind: row.kind, fileName: row.file_name });
    out.set(row.note_id, list);
  }
  return out;
}

interface IncidentRow {
  id: string;
  reference: string;
  status: string;
  category: string;
  severity: string;
  occurred_at: string;
  area: string;
  area_detail: string | null;
  description: string;
  immediate_actions: string;
  first_aid_given: boolean;
  ems_called: boolean;
  transported_to_hospital: boolean;
  contributing_factors: string[];
  equipment_involved: string | null;
  sauna_temp_f: number | null;
  water_temp_f: number | null;
  follow_up_required: boolean;
  follow_up_notes: string | null;
  corrective_actions: string | null;
  resolution_notes: string | null;
  resolved_at: string | null;
  reported_by: string;
  reported_at: string;
}

/**
 * One incident report by reference (INC-YYYY-NNNN), narrative fields only:
 * affected people, witnesses, and contact details never leave the database
 * through this path.
 */
export async function readIncident(scope: KnowledgeScope, reference: string) {
  if (!scope.incidents) {
    return {
      available: false as const,
      error:
        switchedOffError(scope, 'incidents') ??
        'This staff member does not hold the Incident Reports page, so incident reports are not available to them.',
    };
  }
  const { data, error } = await getDb()
    .from('incidents')
    .select(
      'id, reference, status, category, severity, occurred_at, area, area_detail, description, immediate_actions, first_aid_given, ems_called, transported_to_hospital, contributing_factors, equipment_involved, sauna_temp_f, water_temp_f, follow_up_required, follow_up_notes, corrective_actions, resolution_notes, resolved_at, reported_by, reported_at'
    )
    .eq('reference', reference.trim().toUpperCase())
    .neq('status', 'voided')
    .maybeSingle();
  if (error) throw new Error(error.message);

  const row = data as IncidentRow | null;
  if (!row || (scope.incidents === 'mine' && row.reported_by.toLowerCase() !== scope.email)) {
    return {
      available: true as const,
      found: false as const,
      error: `No incident ${reference} is available to this staff member.`,
    };
  }

  return {
    available: true as const,
    found: true as const,
    url: incidentUrl(row.id),
    reference: row.reference,
    status: row.status,
    category: row.category,
    severity: row.severity,
    occurredAt: easternDateTime(row.occurred_at),
    occurredOn: easternDate(row.occurred_at),
    area: row.area,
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
    followUpRequired: row.follow_up_required,
    followUpNotes: row.follow_up_notes,
    correctiveActions: row.corrective_actions,
    resolutionNotes: row.resolution_notes,
    resolvedAt: row.resolved_at ? easternDateTime(row.resolved_at) : null,
    reportedAt: easternDateTime(row.reported_at),
  };
}
