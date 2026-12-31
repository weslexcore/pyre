// What every request carries, and how long a conversation grows before it is
// summarized. Both are what a turn costs more than anything it answers.

import type { SessionAuth } from 'eve/context';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../agent/lib/db', () => ({
  getDb: () => {
    throw new Error('no database in tests');
  },
}));

const { default: instructions } = await import('../agent/instructions/role');
const { COMPACTION_THRESHOLD, contextWindowFor } = await import('../agent/lib/models');

const RUN = '2f1c8f0e-6d0b-4a53-9f0e-0d6a5f0c1b2a';

/** A session opened with one message's attributes and now answering another's. */
function auth(opened: Record<string, string>, now = opened): SessionAuth {
  const caller = (attributes: Record<string, string>) => ({
    authenticator: 'channel-secret',
    principalId: 'pyre-integrations',
    principalType: 'service',
    attributes,
  });
  return { initiator: caller(opened), current: caller(now) } as SessionAuth;
}

const summarizedAt = (session: SessionAuth) =>
  contextWindowFor(session) * COMPACTION_THRESHOLD;

describe('the instructions', () => {
  it('are resolved for the turn alone, so a request carries one copy', () => {
    const { events } = instructions as unknown as {
      events: Record<string, unknown>;
    };
    expect(Object.keys(events)).toEqual(['turn.started']);
  });
});

describe('when a conversation is summarized', () => {
  const chat = { agent: 'knowledge' };
  const routine = { agent: 'knowledge', routine: RUN };

  it('is at 250k tokens, for a chat and for the other roles', () => {
    expect(summarizedAt(auth(chat))).toBe(250_000);
    expect(summarizedAt(auth({}))).toBe(250_000);
    expect(summarizedAt(auth({ agent: 'suggester', run: RUN }))).toBe(250_000);
  });

  it("is at 500k tokens for a routine's own run", () => {
    expect(summarizedAt(auth(routine))).toBe(500_000);
  });

  it("is at 250k again for a follow-up in the routine's chat", () => {
    expect(summarizedAt(auth(routine, chat))).toBe(250_000);
  });
});
