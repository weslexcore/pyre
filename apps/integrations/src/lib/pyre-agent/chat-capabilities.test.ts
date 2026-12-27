import { describe, expect, it } from 'vitest';
import {
  appliesWithoutAskingIn,
  isDefaultCapabilities,
  narrowScope,
  parseChatCapabilities,
  toolGroupsOf,
} from './chat-capabilities';
import { DEFAULT_AGENT_PREFERENCES } from './types';

const ON = { autoApprove: true, alwaysAsk: ['board.create' as const] };

const SCOPE = {
  web: true,
  boards: true,
  inventory: false,
  schedule: true,
  scheduleManage: true,
  scheduleTimesheet: true,
  scheduleChanges: true,
  shiftNotes: 'all' as const,
  incidents: null,
  water: false,
  reads: ['photos', 'schedule_lint', 'journeys'],
};

describe('appliesWithoutAskingIn', () => {
  it('follows the settings when the chat says nothing of its own', () => {
    expect(appliesWithoutAskingIn(ON, 'settings', 'board_card.create')).toBe(true);
    expect(appliesWithoutAskingIn(DEFAULT_AGENT_PREFERENCES, 'settings', 'board_card.create')).toBe(
      false
    );
  });

  it('never applies without Apply in a chat set to ask first, auto-approve or not', () => {
    expect(appliesWithoutAskingIn(ON, 'ask', 'board_card.create')).toBe(false);
  });

  it('applies at once in a chat set to auto-approve, except what always asks', () => {
    const off = { ...ON, autoApprove: false };
    expect(appliesWithoutAskingIn(off, 'auto', 'board_card.create')).toBe(true);
    expect(appliesWithoutAskingIn(off, 'auto', 'board.create')).toBe(false);
  });
});

describe('narrowScope', () => {
  it('takes away the groups switched off, and names them', () => {
    const narrowed = narrowScope(SCOPE, ['web', 'schedule']);
    expect(narrowed).toMatchObject({
      web: false,
      boards: true,
      schedule: false,
      scheduleManage: false,
      scheduleTimesheet: false,
      scheduleChanges: false,
      toolsOff: ['web', 'schedule'],
    });
  });

  it('takes the reads that go with a group, and leaves the rest', () => {
    const narrowed = narrowScope(SCOPE, ['schedule', 'emails', 'shift_notes', 'send']);
    expect(narrowed).toMatchObject({
      reads: ['photos'],
      shiftNotes: null,
      toolsOff: ['schedule', 'emails', 'shift_notes', 'send'],
    });
  });

  it('never widens: a group the person does not hold stays off and is not named', () => {
    const narrowed = narrowScope(SCOPE, ['inventory']);
    expect(narrowed.inventory).toBe(false);
    expect(narrowed.toolsOff).toEqual([]);
  });

  it('leaves the scope alone with nothing switched off', () => {
    expect(narrowScope(SCOPE, [])).toEqual({ ...SCOPE, toolsOff: [] });
  });
});

describe('parseChatCapabilities', () => {
  it('keeps known values only, in order', () => {
    expect(
      parseChatCapabilities({ approval: 'ask', toolsOff: ['schedule', 'nonsense', 'web'] })
    ).toEqual({ approval: 'ask', toolsOff: ['web', 'schedule'] });
  });

  it('reads anything else as the defaults', () => {
    for (const raw of [undefined, null, 'auto', { approval: 'always', toolsOff: 'web' }]) {
      expect(isDefaultCapabilities(parseChatCapabilities(raw))).toBe(true);
    }
  });
});

describe('toolGroupsOf', () => {
  it('offers only the groups the person holds', () => {
    expect(toolGroupsOf(SCOPE)).toEqual([
      'web',
      'boards',
      'schedule',
      'shift_notes',
      'emails',
      'send',
    ]);
  });
});
