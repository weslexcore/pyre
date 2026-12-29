import { describe, expect, it, vi } from 'vitest';
import type { ScheduleLintRuleRow } from '@/lib/db';
import { type MomenceEvent, SESSION_TYPE_TAGS, sessionTypeForTags } from '@/lib/momence-events';
import { runLint } from './lint';
import { defaultRules, resolveRules } from './registry';
import {
  defaultSettings,
  normalizeSettings,
  resolveSettings,
  SETTINGS_ID,
  settingsConflict,
} from './settings';

const row = (over: Partial<ScheduleLintRuleRow>): ScheduleLintRuleRow => ({
  id: SETTINGS_ID,
  kind: SETTINGS_ID,
  label: 'Settings',
  enabled: true,
  params: {},
  updated_by: null,
  created_at: '2026-12-29T12:00:00Z',
  updated_at: '2026-12-29T12:00:00Z',
  ...over,
});

const NOW = new Date('2026-09-14T12:00:00Z');
const event = (over: Partial<MomenceEvent>): MomenceEvent => ({
  id: 1,
  title: 'Session',
  tags: [],
  dateTime: '2026-09-17T22:00:00Z',
  duration: 60,
  ...over,
});

const withTypes = (...types: { type: string; tags: string | string[] }[]) => ({
  tagTypes: [...defaultSettings().tagTypes, ...types],
});

describe('normalizeSettings', () => {
  it('starts from the tags confirmation emails use', () => {
    for (const { type, tags } of SESSION_TYPE_TAGS) {
      for (const tag of tags) expect(sessionTypeForTags([tag])).toBe(type);
    }
    expect(normalizeSettings({})).toEqual({ ok: true, settings: defaultSettings() });
  });

  it('reads typed tags, tidied and without repeats', () => {
    const result = normalizeSettings(
      withTypes({ type: ' Aufguss ', tags: 'Aufguss, Ritual,, ritual' })
    );
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.settings.tagTypes.at(-1)).toEqual({
        type: 'aufguss',
        tags: ['aufguss', 'ritual'],
      });
    }
  });

  it.each([
    [withTypes({ type: 'aufguss', tags: '' }), 'needs at least one tag'],
    [withTypes({ type: '', tags: 'x' }), 'needs a name'],
    [withTypes({ type: 'general', tags: 'x' }), 'pick another name'],
    [withTypes({ type: 'Social', tags: 'x' }), 'listed twice'],
    [withTypes({ type: 'aufguss', tags: 'HIIT' }), 'under both fitness and aufguss'],
    [{ tagTypes: [{ type: 'social', tags: ['social'] }] }, 'has to stay'],
    [{ horizonDays: 3 }, 'Days to look ahead'],
    [{ horizonDays: null }, 'Days to look ahead'],
    [{ runHourEt: 24 }, 'daily check'],
  ])('refuses %j', (raw, error) => {
    expect(normalizeSettings(raw)).toMatchObject({
      ok: false,
      error: expect.stringContaining(error),
    });
  });

  it('falls back to the defaults when the saved row is bad, and never lists it as a rule', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveSettings([row({ params: { horizonDays: 'soon' } })])).toEqual(defaultSettings());
    expect(warn).toHaveBeenCalledTimes(1);
    expect(resolveRules([row({})])).toEqual(defaultRules());
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('settingsConflict', () => {
  it('is quiet for the defaults', () => {
    expect(settingsConflict(defaultSettings(), defaultRules())).toBeNull();
  });

  it('names a rule that still uses a removed type', () => {
    const settings = defaultSettings();
    settings.tagTypes = settings.tagTypes.filter((t) => t.type !== 'social');
    expect(settingsConflict(settings, defaultRules())).toContain('"Special event overlaps"');
  });

  it('names a rule that checks further ahead than a run reads', () => {
    expect(settingsConflict({ ...defaultSettings(), horizonDays: 14 }, defaultRules())).toContain(
      '"Schedule running out"'
    );
    expect(settingsConflict({ ...defaultSettings(), horizonDays: 15 }, defaultRules())).toBeNull();
  });
});

describe('a run with changed settings', () => {
  const run = (events: MomenceEvent[], params: Record<string, unknown>, kinds: string[]) => {
    const rows = [row({ params })];
    return runLint(
      events,
      { now: NOW, ...resolveSettings(rows) },
      resolveRules(rows).filter((r) => kinds.includes(r.kind))
    ).findings;
  };

  it('counts a new tag as a session type', () => {
    const events = [event({ tags: ['Aufguss'] })];
    expect(run(events, {}, ['untagged'])).toHaveLength(1);
    expect(run(events, withTypes({ type: 'aufguss', tags: 'aufguss' }), ['untagged'])).toEqual([]);
  });

  it('treats a new special-event tag as a special event, whatever else is on it', () => {
    const events = [
      event({ id: 1, tags: ['Social', 'Buyout'] }),
      event({ id: 2, tags: ['Open Hours'] }),
    ];
    const tagTypes = defaultSettings().tagTypes.map((t) =>
      t.type === 'special event' ? { ...t, tags: [...t.tags, 'buyout'] } : t
    );
    expect(run(events, {}, ['special-event-overlap'])).toEqual([]);
    expect(run(events, { tagTypes }, ['special-event-overlap']).map((f) => f.key)).toEqual([
      'overlap:1:2',
    ]);
  });

  it('looks as far ahead as it is told', () => {
    const events = [event({ dateTime: '2026-10-20T22:00:00Z' })];
    expect(run(events, {}, ['untagged'])).toEqual([]);
    expect(run(events, { horizonDays: 60 }, ['untagged'])).toHaveLength(1);
  });

  it('reports a rule under the severity saved for it', () => {
    const rules = resolveRules([
      row({ id: 'untagged', kind: 'untagged', params: { severity: 'notice' } }),
    ]).filter((r) => r.kind === 'untagged');
    expect(runLint([event({})], { now: NOW }, rules).findings[0].severity).toBe('notice');
  });
});
