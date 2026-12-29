// The settings the whole lint shares, as opposed to one rule's: which Momence
// tags mean which session type, how far ahead a run looks, and when the daily
// run happens. Edited on /admin/schedule-lint and kept as one row of
// schedule_lint_rules (id and kind both SETTINGS_ID), so a run reads its
// rules and these in the same query. No row means the defaults below.
//
// The tags here are the lint's own reading of the schedule. Confirmation
// emails keep theirs (TAG_TO_TYPE in lib/momence-events.ts), because each type
// there needs an email written for it.
//
// Pure: no I/O.

import type { ScheduleLintRuleRow } from '@/lib/db';
import { DEFAULT_SESSION_TYPE, SESSION_TYPE_TAGS, SPECIAL_EVENT_TYPE } from '@/lib/momence-events';
import { definitionFor } from './rules';
import {
  HORIZON_DAYS,
  LINT_HOUR_ET,
  type LintSettings,
  MAX_HORIZON_DAYS,
  MIN_HORIZON_DAYS,
  type RuleInstance,
  type TagType,
} from './types';

/** The settings row's id and kind; no rule kind may use it. */
export const SETTINGS_ID = 'settings';

const MAX_TYPES = 40;
const MAX_TAGS_PER_TYPE = 30;
const MAX_NAME = 60;

export function defaultSettings(): LintSettings {
  return {
    tagTypes: SESSION_TYPE_TAGS.map(({ type, tags }) => ({ type, tags: [...tags] })),
    horizonDays: HORIZON_DAYS,
    runHourEt: LINT_HOUR_ET,
  };
}

export const typeNames = (settings: Pick<LintSettings, 'tagTypes'>): string[] =>
  settings.tagTypes.map((t) => t.type);

export type SettingsResult = { ok: true; settings: LintSettings } | { ok: false; error: string };

const clean = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

function normalizeTags(raw: unknown, type: string): string[] | string {
  // The form sends what was typed ("run, hiit"); the API may send the list.
  const items = typeof raw === 'string' ? raw.split(',') : raw;
  if (!Array.isArray(items) || !items.every((t) => typeof t === 'string')) {
    return `${type}: tags must be a list of words`;
  }
  const tags = [...new Set(items.map(clean).filter(Boolean))];
  if (tags.length === 0) return `${type} needs at least one tag`;
  if (tags.length > MAX_TAGS_PER_TYPE) return `${type}: at most ${MAX_TAGS_PER_TYPE} tags`;
  if (tags.some((t) => t.length > MAX_NAME)) return `${type}: a tag is too long`;
  return tags;
}

function normalizeTagTypes(raw: unknown): TagType[] | string {
  if (!Array.isArray(raw)) return 'Session types must be a list';
  if (raw.length > MAX_TYPES) return `At most ${MAX_TYPES} session types`;
  const types: TagType[] = [];
  const owner = new Map<string, string>();
  for (const item of raw) {
    const { type: name, tags: rawTags } = (item ?? {}) as Record<string, unknown>;
    const type = typeof name === 'string' ? clean(name) : '';
    if (!type) return 'Every session type needs a name';
    if (type.length > MAX_NAME) return `${type}: the name is too long`;
    if (type === DEFAULT_SESSION_TYPE) {
      return `"${type}" is what a session with no recognised tag is called; pick another name`;
    }
    if (types.some((t) => t.type === type)) return `${type} is listed twice`;
    const tags = normalizeTags(rawTags, type);
    if (typeof tags === 'string') return tags;
    for (const tag of tags) {
      const other = owner.get(tag);
      if (other) return `The tag "${tag}" is under both ${other} and ${type}; keep one`;
      owner.set(tag, type);
    }
    types.push({ type, tags });
  }
  if (!types.some((t) => t.type === SPECIAL_EVENT_TYPE)) {
    return `The ${SPECIAL_EVENT_TYPE} type has to stay: the rules need to know which sessions are special events`;
  }
  return types;
}

function wholeNumber(raw: unknown, label: string, min: number, max: number): number | string {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    return `${label} must be a whole number from ${min} to ${max}`;
  }
  return raw;
}

/** Missing keys take the default; a wrong value is an error saying which. */
export function normalizeSettings(raw: unknown): SettingsResult {
  const source = { ...defaultSettings(), ...(raw && typeof raw === 'object' ? raw : {}) };
  const tagTypes = normalizeTagTypes(source.tagTypes);
  if (typeof tagTypes === 'string') return { ok: false, error: tagTypes };
  const horizonDays = wholeNumber(
    source.horizonDays,
    'Days to look ahead',
    MIN_HORIZON_DAYS,
    MAX_HORIZON_DAYS
  );
  if (typeof horizonDays === 'string') return { ok: false, error: horizonDays };
  const runHourEt = wholeNumber(source.runHourEt, 'The hour of the daily check', 0, 23);
  if (typeof runHourEt === 'string') return { ok: false, error: runHourEt };
  return { ok: true, settings: { tagTypes, horizonDays, runHourEt } };
}

/** The saved settings, or the defaults when there are none that still validate. */
export function resolveSettings(rows: ScheduleLintRuleRow[]): LintSettings {
  const row = rows.find((r) => r.id === SETTINGS_ID);
  if (!row) return defaultSettings();
  const result = normalizeSettings(row.params);
  if (result.ok) return result.settings;
  console.warn(`[schedule-lint] settings: ${result.error}; using defaults`);
  return defaultSettings();
}

/**
 * Why these rules cannot run under these settings, or null. Checked before
 * either side is saved, because both failures are silent afterwards: a rule
 * naming a type that is gone stops matching anything, and a rule that needs
 * more days than a run reads reports a gap that is not there.
 */
export function settingsConflict(settings: LintSettings, rules: RuleInstance[]): string | null {
  const known = typeNames(settings);
  for (const rule of rules) {
    for (const field of definitionFor(rule.kind)?.fields ?? []) {
      const value = rule.params[field.key];
      if (field.type === 'type' || field.type === 'types') {
        const used = (Array.isArray(value) ? value : [value]) as string[];
        const missing = used.find((type) => !known.includes(type));
        if (missing !== undefined) {
          return `The rule "${rule.label}" uses the session type "${missing}"; change that rule first`;
        }
      }
      if (field.withinHorizon && Number(value) >= settings.horizonDays) {
        return `The rule "${rule.label}" looks ${value} days ahead, so the check has to look further than that (it is set to ${settings.horizonDays} days)`;
      }
    }
  }
  return null;
}
