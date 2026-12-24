import { describe, expect, it } from 'vitest';
import {
  applyConversationStates,
  applyConversationTitles,
  cleanGeneratedTitle,
  cleanTypedTitle,
  conversationTitle,
  GENERATED_TITLE_MAX_LENGTH,
  groupConversations,
  limitConversations,
  quotesFromJson,
  steersFromJson,
  TITLE_MAX_LENGTH,
} from './history';

describe('cleanGeneratedTitle', () => {
  it('strips the quotes, markdown and full stop a model adds', () => {
    expect(cleanGeneratedTitle('"Left tub shock schedule."')).toBe('Left tub shock schedule');
    expect(cleanGeneratedTitle('**Title: Closing checklist**\n\nHope that helps')).toBe(
      'Closing checklist'
    );
    expect(cleanGeneratedTitle('# Next   shift')).toBe('Next shift');
  });

  it('cuts a title that runs on, and gives nothing for nothing', () => {
    const long = cleanGeneratedTitle('word '.repeat(40));
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(GENERATED_TITLE_MAX_LENGTH);
    expect(cleanGeneratedTitle('  \n ""')).toBe('');
  });
});

describe('quotesFromJson', () => {
  it('keeps the strings, in order, and nothing else', () => {
    expect(quotesFromJson(['  shock weekly ', 3, '', 'test pH'])).toEqual([
      'shock weekly',
      'test pH',
    ]);
    expect(quotesFromJson(null)).toEqual([]);
    expect(quotesFromJson('shock weekly')).toEqual([]);
  });
});

describe('cleanTypedTitle', () => {
  it('keeps one single-spaced line', () => {
    expect(cleanTypedTitle('  Tub   shock\nnotes ')).toBe('Tub shock notes');
  });

  it('refuses nothing, too much, and what is not text', () => {
    expect(cleanTypedTitle('   ')).toBeNull();
    expect(cleanTypedTitle('x'.repeat(81))).toBeNull();
    expect(cleanTypedTitle(42)).toBeNull();
  });
});

describe('applyConversationTitles', () => {
  it('calls a conversation by its written title and leaves the rest alone', () => {
    const at = '2026-12-10T10:00:00Z';
    const list = [
      {
        sessionId: 'a',
        title: 'When was the left tub last shocked?',
        startedAt: at,
        lastAt: at,
        turnCount: 1,
      },
      { sessionId: 'b', title: 'When is my next shift?', startedAt: at, lastAt: at, turnCount: 1 },
    ];
    const result = applyConversationTitles(list, [
      { conversation_id: 'a', title: 'Left tub shock history' },
    ]);
    expect(result[0]).toMatchObject({ title: 'Left tub shock history', titled: true });
    expect(result[1]).toEqual(list[1]);
  });
});

describe('applyConversationStates', () => {
  const conversation = (sessionId: string, lastAt: string) => ({
    sessionId,
    title: sessionId,
    startedAt: lastAt,
    lastAt,
    turnCount: 1,
  });
  const list = [
    conversation('kept', '2026-12-10T10:00:00Z'),
    conversation('archived', '2026-12-10T10:00:00Z'),
    conversation('revived', '2026-12-12T10:00:00Z'),
    conversation('deleted', '2026-12-10T10:00:00Z'),
  ];
  const at = '2026-12-11T00:00:00Z';
  const result = applyConversationStates(list, [
    { conversation_id: 'archived', state: 'archived', updated_at: at },
    { conversation_id: 'revived', state: 'archived', updated_at: at },
    { conversation_id: 'deleted', state: 'deleted', updated_at: at },
  ]);

  it('drops a deleted conversation and keeps the order of the rest', () => {
    expect(result.map((c) => c.sessionId)).toEqual(['kept', 'archived', 'revived']);
  });

  it('marks an archived conversation', () => {
    expect(result.find((c) => c.sessionId === 'archived')?.archived).toBe(true);
    expect(result.find((c) => c.sessionId === 'kept')?.archived).toBeUndefined();
  });

  it('lists a conversation written into after it was archived as usual', () => {
    expect(result.find((c) => c.sessionId === 'revived')?.archived).toBeUndefined();
  });
});

describe('limitConversations', () => {
  const at = '2026-12-10T10:00:00Z';
  const list = ['a', 'b', 'c', 'd'].map((sessionId) => ({
    sessionId,
    title: sessionId,
    startedAt: at,
    lastAt: at,
    turnCount: 1,
  }));
  const ids = (pinned: string[], limit: number) =>
    limitConversations(list, new Set(pinned), limit).map((c) => c.sessionId);

  it('keeps the first ones', () => {
    expect(ids([], 2)).toEqual(['a', 'b']);
  });

  it('keeps a pinned one past the limit, in its place, without costing another its own', () => {
    expect(ids(['d'], 2)).toEqual(['a', 'b', 'd']);
    expect(ids(['a'], 2)).toEqual(['a', 'b', 'c']);
  });
});

describe('conversationTitle', () => {
  it('keeps a short one-line question as is', () => {
    expect(conversationTitle('  When was the left tub last shocked?  ')).toBe(
      'When was the left tub last shocked?'
    );
  });

  it('uses only the first line of a multi-line question', () => {
    expect(conversationTitle('What do we tell a pregnant guest?\nShe wants to plunge.')).toBe(
      'What do we tell a pregnant guest?'
    );
  });

  it('cuts a long question with an ellipsis within the row limit', () => {
    const title = conversationTitle('x'.repeat(200));
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX_LENGTH);
  });

  it('falls back when nothing was recorded', () => {
    expect(conversationTitle('')).toBe('Untitled conversation');
    expect(conversationTitle('\n  \n')).toBe('Untitled conversation');
  });
});

describe('groupConversations', () => {
  const rows = [
    { session_id: 'b', question: 'Follow-up in b', asked_at: '2026-09-02T12:05:00Z' },
    { session_id: 'a', question: 'Only question in a', asked_at: '2026-09-02T11:00:00Z' },
    { session_id: 'b', question: 'First question in b', asked_at: '2026-09-02T09:00:00Z' },
    { session_id: 'c', question: 'Old chat', asked_at: '2026-08-30T08:00:00Z' },
  ];

  it('folds rows into one conversation per session, newest activity first', () => {
    const result = groupConversations(rows);
    expect(result.map((c) => c.sessionId)).toEqual(['b', 'a', 'c']);
    expect(result[0]).toEqual({
      sessionId: 'b',
      title: 'First question in b',
      startedAt: '2026-09-02T09:00:00Z',
      lastAt: '2026-09-02T12:05:00Z',
      turnCount: 2,
    });
    expect(result[1]?.turnCount).toBe(1);
  });

  it('titles a conversation by its earliest recorded question, skipping blank rows', () => {
    const result = groupConversations([
      { session_id: 's', question: '', asked_at: '2026-09-02T09:00:00Z' },
      { session_id: 's', question: 'Recorded later', asked_at: '2026-09-02T09:01:00Z' },
    ]);
    expect(result[0]?.title).toBe('Recorded later');
    expect(result[0]?.startedAt).toBe('2026-09-02T09:00:00Z');
  });

  it('titles a conversation with nothing recorded yet as untitled', () => {
    const result = groupConversations([
      { session_id: 's', question: '', asked_at: '2026-09-02T09:00:00Z' },
    ]);
    expect(result[0]?.title).toBe('Untitled conversation');
  });

  it('caps the list', () => {
    expect(groupConversations(rows, 2).map((c) => c.sessionId)).toEqual(['b', 'a']);
  });

  it('is empty for no rows', () => {
    expect(groupConversations([])).toEqual([]);
  });
});

describe('steersFromJson', () => {
  it('reads the steer texts in order and skips anything malformed', () => {
    expect(
      steersFromJson([
        { text: ' Only upstairs ', at: '2026-12-09T10:00:00Z' },
        { at: 'no text' },
        null,
        { text: 'And the bucket', at: '2026-12-09T10:01:00Z' },
      ])
    ).toEqual(['Only upstairs', 'And the bucket']);
    expect(steersFromJson(null)).toEqual([]);
  });
});
