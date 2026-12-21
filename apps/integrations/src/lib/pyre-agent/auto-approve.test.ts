import { describe, expect, it } from 'vitest';
import { artifactNamesWrite } from './artifact-data';
import { type Cadence, describeCadence, nextRunAt, parseRoutineInput } from './cadence';
import { parsePreferences } from './preferences';
import { appliesWithoutAsking, DEFAULT_AGENT_PREFERENCES, DEFAULT_ALWAYS_ASK } from './types';

describe('appliesWithoutAsking', () => {
  it('asks for everything until auto-approve is on', () => {
    expect(appliesWithoutAsking(DEFAULT_AGENT_PREFERENCES, 'board_card.update')).toBe(false);
  });

  it('applies what is not on the always-ask list once it is on', () => {
    const prefs = { autoApprove: true, alwaysAsk: [...DEFAULT_ALWAYS_ASK] };
    expect(appliesWithoutAsking(prefs, 'board_card.update')).toBe(true);
    expect(appliesWithoutAsking(prefs, 'board.create')).toBe(false);
    expect(appliesWithoutAsking(prefs, 'board_section.change')).toBe(false);
    expect(appliesWithoutAsking(prefs, 'schedule_crew.change')).toBe(false);
  });
});

describe('parsePreferences', () => {
  it('keeps each kind once, in the order of the list', () => {
    const parsed = parsePreferences({
      autoApprove: true,
      alwaysAsk: ['schedule.review', 'board.create', 'board.create'],
    });
    expect(parsed).toEqual({
      ok: true,
      prefs: { autoApprove: true, alwaysAsk: ['board.create', 'schedule.review'] },
    });
  });

  it('refuses a body without a yes or no, or with a kind it does not know', () => {
    expect(parsePreferences({ alwaysAsk: [] })).toMatchObject({ ok: false });
    expect(parsePreferences({ autoApprove: true, alwaysAsk: ['nope.kind'] })).toMatchObject({
      ok: false,
    });
  });
});

describe('artifactNamesWrite', () => {
  const html = "<script>pyre.write('board_card.update', { cardId, column: 'done' })</script>";
  it('finds a kind the page names as a whole word', () => {
    expect(artifactNamesWrite(html, 'board_card.update')).toBe(true);
    expect(artifactNamesWrite(html, 'board_card.create')).toBe(false);
    expect(artifactNamesWrite('xboard_card.update', 'board_card.update')).toBe(false);
    expect(artifactNamesWrite(html, 'board_card')).toBe(false);
  });
});

describe('manual routines', () => {
  const manual: Cadence = { frequency: 'manual', weekdays: [], monthDay: null, hour: 8 };
  it('never come due, and say so', () => {
    expect(nextRunAt(manual, new Date('2026-12-21T12:00:00Z'))).toBeNull();
    expect(describeCadence(manual)).toMatch(/Run now/);
  });

  it('save without days', () => {
    expect(
      parseRoutineInput({ title: 'Draft', prompt: 'Sum up the week', frequency: 'manual', hour: 8 })
    ).toMatchObject({ ok: true, value: { cadence: { frequency: 'manual' } } });
  });
});
