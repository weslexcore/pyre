import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { buildSenderBlock, chatTopic, conversationAccess } from './sharing';

type Row = Record<string, string>;

/** A stand-in for the three tables conversationAccess reads, filtered by .eq(). */
function fakeDb(tables: Record<string, Row[]>): SupabaseClient {
  const from = (table: string) => {
    const filters: [string, string][] = [];
    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        filters.push([column, value]);
        return query;
      },
      limit: () => query,
      maybeSingle: async () => ({
        data: (tables[table] ?? []).find((row) => filters.every(([c, v]) => row[c] === v)) ?? null,
        error: null,
      }),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient;
}

const ANA = 'ana@pyre.test';
const SAM = 'sam@pyre.test';

describe('conversationAccess', () => {
  it('is the owner of their own conversation, and of a session not logged yet', async () => {
    const db = fakeDb({ knowledge_queries: [{ session_id: 's1', asked_by: ANA }] });
    expect(await conversationAccess(db, ANA, 's1')).toEqual({
      conversationId: 's1',
      ownerEmail: ANA,
      role: 'owner',
    });
    expect((await conversationAccess(db, ANA, 'new')).role).toBe('owner');
  });

  it("has no access to somebody else's conversation", async () => {
    const db = fakeDb({ knowledge_queries: [{ session_id: 's1', asked_by: ANA }] });
    expect(await conversationAccess(db, SAM, 's1')).toEqual({
      conversationId: 's1',
      ownerEmail: SAM,
      role: 'none',
    });
  });

  it("is a collaborator once it is shared, read as its owner's", async () => {
    const db = fakeDb({
      knowledge_queries: [{ session_id: 's1', asked_by: ANA }],
      pyre_agent_conversation_shares: [
        { conversation_id: 's1', owner_email: ANA, shared_with_email: SAM },
      ],
    });
    expect(await conversationAccess(db, SAM, 's1')).toEqual({
      conversationId: 's1',
      ownerEmail: ANA,
      role: 'collaborator',
    });
  });

  it('follows a continuing session to its conversation', async () => {
    const links = [{ session_id: 's2', conversation_id: 's1', owner_email: ANA }];
    const shared = fakeDb({
      pyre_agent_session_links: links,
      pyre_agent_conversation_shares: [
        { conversation_id: 's1', owner_email: ANA, shared_with_email: SAM },
      ],
    });
    expect(await conversationAccess(shared, ANA, 's2')).toMatchObject({
      conversationId: 's1',
      role: 'owner',
    });
    expect(await conversationAccess(shared, SAM, 's2')).toMatchObject({
      conversationId: 's1',
      ownerEmail: ANA,
      role: 'collaborator',
    });
    const unshared = fakeDb({ pyre_agent_session_links: links });
    expect((await conversationAccess(unshared, SAM, 's2')).role).toBe('none');
  });
});

describe('buildSenderBlock and chatTopic', () => {
  it('names the sender on a line of its own, without markup from the address', () => {
    expect(buildSenderBlock('sam@pyre.test')).toContain('<sent-by>sam@pyre.test</sent-by>');
    expect(buildSenderBlock('sam<x>@pyre.test')).toContain('<sent-by>samx@pyre.test</sent-by>');
  });

  it('keys the topic by conversation', () => {
    expect(chatTopic('s1')).toBe('pyre-chat:s1');
  });
});
