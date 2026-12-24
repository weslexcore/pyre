// What Pyre Agent reads of /admin/journeys, on behalf of the person in the
// conversation: the journey list (flags, trigger, last-30-day numbers) and one
// journey in full — its definition and revision (what a suggest_journey_edit
// is made against), the Momence tags it names that don't exist, its funnel
// over 7 / 30 / 90 days (lib/email/journeys/performance, the Performance
// tab's numbers), and optionally one step rendered as it would send, as
// subject and plain text with sample merge values.
//
// Gated like the page and every /api/admin/journeys route: /admin/journeys.
// Counts and reasons only: no address, member id or person ever leaves, which
// matters now that a mailing-list sign-up enrolls people who are not Momence
// customers by email alone. Shaping is pure and split from the loading so
// journeys.test.ts needs no database. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import type { JourneyRow } from '@/lib/db';
import {
  type JourneyStats,
  journeyStats,
  missingTags,
  renderStep,
  tagsIn,
} from '@/lib/email/journeys/admin';
import type { JourneyPerformanceResponse } from '@/lib/email/journeys/api-types';
import { journeyPerformance, performanceDays } from '@/lib/email/journeys/performance';
import {
  ANCHORS,
  describeCondition,
  type JourneyDefinition,
  type JourneyRecord,
  journeyCampaign,
  MAILING_LIST_TRIGGER_LIST_LABELS,
  PURCHASE_TRIGGER_KIND_LABELS,
  TRIGGERS,
  type Trigger,
} from '@/lib/email/journeys/schema';
import { journeysInOrder, loadJourneySections } from '@/lib/email/journeys/sections';
import { listJourneyRows } from '@/lib/email/journeys/store';
import type { EmailSection } from '@/lib/email/sections';
import type { AgentRead, AgentReader, ReadError } from './types';

export const JOURNEYS_HREF = '/admin/journeys';
export const journeyHref = (id: string) => `${JOURNEYS_HREF}/${encodeURIComponent(id)}`;

const MAX_QUERY = 80;
const TEXT_CAP = 4000;

export function canReadJourneys(access: PageAccess): boolean {
  return canViewPage(access, JOURNEYS_HREF);
}

// --- Describing a definition in words ---

/** The trigger as one line, e.g. "Joins the mailing list (Newsletter; sources: promo_popup)". */
export function describeTrigger(trigger: Trigger): string {
  const label = TRIGGERS[trigger.type].label;
  switch (trigger.type) {
    case 'session-booked':
      return trigger.firstBookingOnly ? `${label} (first booking only)` : label;
    case 'purchased':
      return trigger.kinds.length > 0
        ? `${label} (${trigger.kinds.map((k) => PURCHASE_TRIGGER_KIND_LABELS[k]).join(', ')})`
        : label;
    case 'mailing-list-joined': {
      const parts = [MAILING_LIST_TRIGGER_LIST_LABELS[trigger.list]];
      parts.push(
        trigger.sources.length > 0
          ? `sources: ${trigger.sources.join(', ')}`
          : 'any website form, or added by staff'
      );
      return `${label} (${parts.join('; ')}). Most are not Momence customers yet: conditions read as "no", Momence merge fields are empty, and tag actions wait until they are.`;
    }
    case 'sweep': {
      const parts: string[] = [];
      if (trigger.inactiveDays) parts.push(`not seen for ${trigger.inactiveDays}+ days`);
      if (trigger.maxInactiveDays) parts.push(`seen within ${trigger.maxInactiveDays} days`);
      if (trigger.minVisits) parts.push(`${trigger.minVisits}+ visits`);
      if (trigger.withTags.length > 0) parts.push(`tagged ${trigger.withTags.join(' + ')}`);
      if (trigger.withoutTags.length > 0)
        parts.push(`not tagged ${trigger.withoutTags.join(', ')}`);
      if (trigger.withActivePurchase) parts.push('holding an active membership or pack');
      return parts.length > 0 ? `${label}: ${parts.join(', ')}` : label;
    }
    default:
      return label;
  }
}

function describeTiming(step: JourneyDefinition['steps'][number]): string {
  if (step.sendImmediately) return 'sends immediately';
  const h = step.timing.offsetHours;
  const amount =
    h === 0
      ? 'at'
      : Math.abs(h) % 24 === 0
        ? `${Math.abs(h) / 24} day${Math.abs(h) === 24 ? '' : 's'} ${h < 0 ? 'before' : 'after'}`
        : `${Math.abs(h)} hour${Math.abs(h) === 1 ? '' : 's'} ${h < 0 ? 'before' : 'after'}`;
  return `${amount} ${ANCHORS[step.timing.anchor].label.toLowerCase()}`;
}

/** The steps as the editor lists them: key, name, timing, subject, skip rules. */
export function stepOutline(definition: JourneyDefinition) {
  return definition.steps.map((s) => ({
    key: s.key,
    name: s.name || s.key,
    ...(s.archived ? { archived: true } : {}),
    timing: describeTiming(s),
    ...(s.content.type === 'blocks'
      ? { subject: s.content.subject, blocks: s.content.blocks.length }
      : { email: 'none' }),
    ...(s.skipIf.length > 0 ? { skipIf: s.skipIf.map(describeCondition) } : {}),
    ...(s.actions.length > 0 ? { actions: s.actions.length } : {}),
  }));
}

// --- Finding journeys ---

export interface JourneyEntry {
  row: JourneyRow;
  record: JourneyRecord | null;
  error: string | null;
}

/** An exact id or name, else every journey whose name or id holds all the words. */
export function findJourneys(entries: JourneyEntry[], query: string): JourneyEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const exact = entries.filter((e) => e.row.id === q || e.row.name.toLowerCase() === q);
  if (exact.length > 0) return exact;
  const words = q.split(/[^a-z0-9]+/).filter((w) => w && w !== 'journey' && w !== 'the');
  if (words.length === 0) return [];
  return entries.filter((e) => {
    const hay = `${e.row.name} ${e.row.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// --- The list ---

function flags(row: JourneyRow) {
  return {
    status: row.archived
      ? 'archived'
      : row.enabled
        ? row.test_mode
          ? 'on, test mode'
          : 'live'
        : 'off',
    enabled: row.enabled,
    testMode: row.test_mode,
    archived: row.archived,
  };
}

export function shapeJourneyList(
  entries: JourneyEntry[],
  sections: EmailSection[],
  stats: Record<string, JourneyStats>,
  input: { query: string; includeArchived: boolean }
) {
  const names = new Map(sections.map((s) => [s.id, s.name]));
  const sectionOf = (row: Pick<JourneyRow, 'section_id'>) =>
    (row.section_id && names.get(row.section_id)) || null;
  const ordered = journeysInOrder(
    entries.map(({ row }) => ({
      id: row.id,
      name: row.name,
      archived: row.archived,
      section: sectionOf(row),
      sectionId: row.section_id,
      sortOrder: row.sort_order,
    })),
    sections
  );
  const found = findJourneys(entries, input.query).filter(
    (e) => input.includeArchived || !e.row.archived
  );
  return {
    count: found.length,
    journeys: found.map((e) => {
      const s = stats[e.row.id];
      return {
        id: e.row.id,
        name: e.row.name,
        ...flags(e.row),
        section: sectionOf(e.row),
        revision: e.row.revision,
        ...(e.record
          ? {
              trigger: describeTrigger(e.record.definition.trigger),
              steps: e.record.definition.steps.filter((st) => !st.archived).length,
              campaign: journeyCampaign(e.row.id, e.record.definition),
            }
          : { invalid: e.error ?? 'The definition does not parse' }),
        people: { active: s?.active ?? 0, completed: s?.completed ?? 0, exited: s?.exited ?? 0 },
        last30Days: {
          sent: s?.sent30d ?? 0,
          delivered: s?.delivered30d ?? 0,
          clicked: s?.clicked30d ?? 0,
        },
        url: journeyHref(e.row.id),
      };
    }),
    // The page top to bottom, whatever the filters: what propose_journey_sections changes.
    arrangement: [null, ...sections.map((s) => s.name)].map((section) => ({
      section,
      journeys: ordered
        .filter((j) => j.section === section)
        .map(({ id, name, archived }) => ({ id, name, ...(archived ? { archived } : {}) })),
    })),
    notes: [
      'A journey sends to customers only when it is on and not in test mode (status live). In test mode it sends to the email whitelist only.',
      "Open tracking is off, so lead with delivered and clicked. Visits, bookings and purchases are on get_campaign_performance under the journey's campaign.",
    ],
    url: JOURNEYS_HREF,
  };
}

// --- One journey ---

export interface RenderedStepText {
  subject: string;
  text: string;
  missing: string[];
  /** Events the email would go out without now, and why. */
  eventProblems?: string[];
}

export function shapeJourney(
  entry: JourneyEntry & { record: JourneyRecord },
  performance: JourneyPerformanceResponse | null,
  extra: {
    missingTags: string[] | null;
    step?: { key: string; rendered: RenderedStepText | ReadError };
  }
) {
  const { row, record } = entry;
  const def = record.definition;
  const perf = performance
    ? {
        days: performance.days,
        entered: performance.entered,
        finished: performance.finished,
        left: performance.left,
        active: performance.active,
        leaveReasons: performance.leaveReasons,
        turnedAway: performance.turnedAway,
        turnedAwayReasons: performance.turnedAwayReasons,
        totals: performance.totals,
        steps: performance.steps.map((s) => ({
          key: s.key,
          name: s.name,
          ...(s.archived ? { archived: true } : {}),
          sent: s.sent,
          delivered: s.delivered,
          clicked: s.clicked,
          bounced: s.bounced,
          skipped: s.skipped,
          ...(s.skipReasons.length > 0 ? { skipReasons: s.skipReasons } : {}),
        })),
        ...(performance.stepLogSince ? { stepLogSince: performance.stepLogSince } : {}),
      }
    : null;

  let step: Record<string, unknown> | undefined;
  if (extra.step) {
    const r = extra.step.rendered;
    step =
      'error' in r
        ? { key: extra.step.key, error: r.error }
        : {
            key: extra.step.key,
            subject: r.subject,
            text: r.text.length > TEXT_CAP ? `${r.text.slice(0, TEXT_CAP)}…` : r.text,
            ...(r.missing.length > 0 ? { missingMergeFields: r.missing } : {}),
            ...(r.eventProblems ? { eventProblems: r.eventProblems } : {}),
            note: "Rendered with sample merge values; a real send fills in each person's own.",
          };
  }

  return {
    id: row.id,
    name: row.name,
    ...flags(row),
    revision: row.revision,
    updatedAt: row.updated_at,
    trigger: describeTrigger(def.trigger),
    ...(def.enrollIf.length > 0 ? { enrollIf: def.enrollIf.map(describeCondition) } : {}),
    ...(def.exitIf.length > 0 ? { exitIf: def.exitIf.map(describeCondition) } : {}),
    campaign: journeyCampaign(row.id, def),
    outline: stepOutline(def),
    ...(extra.missingTags && extra.missingTags.length > 0
      ? { missingTags: extra.missingTags }
      : {}),
    ...(perf ? { performance: perf } : {}),
    ...(step ? { step } : {}),
    definition: def,
    notes: [
      'To suggest a change, send the whole definition back with this revision (suggest_journey_edit). Keep step keys; archive a step rather than removing it.',
      ...(extra.missingTags === null ? ['Momence could not be asked whether its tags exist.'] : []),
      'Opens are undercounted (open tracking is off); lead with delivered and clicked.',
    ],
    url: journeyHref(row.id),
  };
}

// --- The reads ---

export interface JourneyReadDeps {
  rows: () => Promise<JourneyEntry[]>;
  sections: (db: SupabaseClient) => Promise<EmailSection[]>;
  stats: (db: SupabaseClient) => Promise<Record<string, JourneyStats>>;
  performance: (
    db: SupabaseClient,
    id: string,
    days: number
  ) => Promise<JourneyPerformanceResponse | null>;
  missingTags: (tags: string[]) => Promise<string[] | null>;
  renderStep: (
    campaign: string,
    step: JourneyDefinition['steps'][number]
  ) => Promise<RenderedStepText | ReadError>;
}

const defaultDeps: JourneyReadDeps = {
  rows: listJourneyRows,
  sections: loadJourneySections,
  stats: (db) => journeyStats(db),
  performance: journeyPerformance,
  missingTags,
  async renderStep(campaign, step) {
    const r = await renderStep(campaign, step.content, { stepKey: step.key, plainText: true });
    if ('error' in r) return { error: r.error };
    return {
      subject: r.subject,
      text: r.text ?? '',
      missing: r.missing,
      ...(r.eventProblems.length > 0 ? { eventProblems: r.eventProblems } : {}),
    };
  },
};

function text(value: unknown, cap = MAX_QUERY): string {
  return typeof value === 'string' ? value.trim().slice(0, cap) : '';
}

export async function readJourneyList(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>,
  deps: JourneyReadDeps = defaultDeps
): Promise<Record<string, unknown> | ReadError> {
  const [entries, sections, stats] = await Promise.all([
    deps.rows(),
    deps.sections(db),
    deps.stats(db),
  ]);
  return shapeJourneyList(entries, sections, stats, {
    query: text(input.query),
    includeArchived: input.includeArchived === true,
  });
}

export async function readJourney(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>,
  deps: JourneyReadDeps = defaultDeps
): Promise<Record<string, unknown> | ReadError> {
  const query = text(input.id) || text(input.journey) || text(input.query);
  if (!query) return { error: 'Which journey? Give its id or name (get_journeys lists them).' };
  const matches = findJourneys(await deps.rows(), query);
  if (matches.length === 0) {
    return { error: `No journey matches "${query}". get_journeys lists them.`, status: 404 };
  }
  if (matches.length > 1) {
    return {
      error: `"${query}" matches ${matches.length} journeys: ${matches
        .slice(0, 10)
        .map((m) => `${m.row.name} (${m.row.id})`)
        .join(', ')}. Ask which one, or pass its id.`,
    };
  }
  const entry = matches[0];
  if (!entry.record) {
    return {
      id: entry.row.id,
      name: entry.row.name,
      revision: entry.row.revision,
      invalid: entry.error ?? 'The definition does not parse',
      definition: entry.row.definition,
      url: journeyHref(entry.row.id),
    };
  }
  const record = entry.record;
  const days = performanceDays(input.days);
  const stepKey = text(input.stepKey ?? input.step, 60);
  const step = stepKey ? record.definition.steps.find((s) => s.key === stepKey) : undefined;
  if (stepKey && !step) {
    return {
      error: `This journey has no step "${stepKey}". Its steps: ${record.definition.steps.map((s) => s.key).join(', ')}.`,
    };
  }
  const [performance, missing, rendered] = await Promise.all([
    deps.performance(db, record.id, days),
    deps.missingTags(tagsIn(record.definition)),
    step ? deps.renderStep(journeyCampaign(record.id, record.definition), step) : undefined,
  ]);
  return shapeJourney({ ...entry, record }, performance, {
    missingTags: missing,
    ...(step && rendered ? { step: { key: step.key, rendered } } : {}),
  });
}

export const journeysRead: AgentRead = {
  canRead: canReadJourneys,
  noAccess: 'Journeys are on the Journeys page, which this person does not hold.',
  read: (db, reader, input) => readJourneyList(db, reader, input),
};

export const journeyRead: AgentRead = {
  canRead: canReadJourneys,
  noAccess: 'Journeys are on the Journeys page, which this person does not hold.',
  read: (db, reader, input) => readJourney(db, reader, input),
};
