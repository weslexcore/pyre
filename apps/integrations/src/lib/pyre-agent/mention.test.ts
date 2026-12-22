import { describe, expect, it } from 'vitest';
import { isAgentActor, mentionsAgent, normalizeAgentHandle } from './mention';

describe('normalizeAgentHandle', () => {
  it('stores a handle lowercase and without its @', () => {
    expect(normalizeAgentHandle('@Pyre')).toBe('pyre');
    expect(normalizeAgentHandle('  sauna-bot ')).toBe('sauna-bot');
  });

  it('refuses what could not be typed as one word, or is too short or long', () => {
    for (const bad of ['', '@', 'p', 'pyre agent', '9lives', 'a@b.c', 'x'.repeat(31), 42, null]) {
      expect(normalizeAgentHandle(bad), String(bad)).toBeNull();
    }
  });
});

describe('mentionsAgent', () => {
  it('finds the handle as a word of its own, in any case', () => {
    expect(mentionsAgent('@pyre what is left to do here?', 'pyre')).toBe(true);
    expect(mentionsAgent('Can you check this, @Pyre?', 'pyre')).toBe(true);
    expect(mentionsAgent('(@pyre) move this to Done', 'pyre')).toBe(true);
    expect(mentionsAgent('line one\n@pyre', 'pyre')).toBe(true);
  });

  it('is not set off by longer words, addresses, or a person’s mention', () => {
    expect(mentionsAgent('ask @pyresauna', 'pyre')).toBe(false);
    expect(mentionsAgent('mail sam@pyre.com', 'pyre')).toBe(false);
    expect(mentionsAgent('thanks @pyre@example.com', 'pyre')).toBe(false);
    expect(mentionsAgent('nothing here', 'pyre')).toBe(false);
  });

  it('ignores the handle inside code', () => {
    expect(mentionsAgent('type `@pyre` to ask', 'pyre')).toBe(false);
    expect(mentionsAgent('```\n@pyre\n```', 'pyre')).toBe(false);
  });

  it('follows the handle the admins chose', () => {
    expect(mentionsAgent('@ember summarize this', 'ember')).toBe(true);
    expect(mentionsAgent('@pyre summarize this', 'ember')).toBe(false);
    expect(mentionsAgent('@pyre', 'not a handle')).toBe(false);
  });
});

describe('isAgentActor', () => {
  it('knows the agent from a person', () => {
    expect(isAgentActor('pyre-agent')).toBe(true);
    expect(isAgentActor('sam@pyresauna.com')).toBe(false);
    expect(isAgentActor(null)).toBe(false);
  });
});
