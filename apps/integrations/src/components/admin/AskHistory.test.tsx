// Static-markup render of the conversation list: a conversation a saved
// routine opened is listed under the routine's name with a Routine marker;
// one the person started is listed by its first question.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AskHistory, filterConversations } from './AskHistory';

const now = new Date().toISOString();

function render(conversations: Parameters<typeof AskHistory>[0]['conversations']) {
  return renderToStaticMarkup(
    <AskHistory
      conversations={conversations}
      activeSessionId={null}
      openingSessionId={null}
      loading={false}
      error={null}
      busy={false}
      onSelect={() => {}}
      onNew={() => {}}
      isAdmin={false}
    />
  );
}

describe('filterConversations', () => {
  const at = new Date().toISOString();
  const list = [
    { sessionId: 'a', title: 'When is my next shift?', startedAt: at, lastAt: at, turnCount: 1 },
    {
      sessionId: 'b',
      title: 'Read every shift note from the past week',
      startedAt: at,
      lastAt: at,
      turnCount: 1,
      routine: { routineId: 'r1', title: 'Weekly summary' },
    },
  ];
  const ids = (...args: Parameters<typeof filterConversations>) =>
    filterConversations(...args).map((c) => c.sessionId);

  it('splits routines from the conversations a person started', () => {
    expect(ids(list, 'all', '')).toEqual(['a', 'b']);
    expect(ids(list, 'routines', '')).toEqual(['b']);
    expect(ids(list, 'conversations', '')).toEqual(['a']);
  });

  it('searches the name the row shows, every word, any case', () => {
    expect(ids(list, 'all', 'SHIFT next')).toEqual(['a']);
    expect(ids(list, 'all', 'weekly')).toEqual(['b']);
    // A routine is listed by its name, not by the request it sends.
    expect(ids(list, 'all', 'shift note')).toEqual([]);
    expect(ids(list, 'conversations', 'weekly')).toEqual([]);
  });
});

describe('AskHistory', () => {
  it('marks a routine conversation and names it after the routine', () => {
    const html = render([
      {
        sessionId: 's1',
        title: 'Read every shift note from the past seven days and summarize…',
        startedAt: now,
        lastAt: now,
        turnCount: 1,
        routine: { routineId: 'r1', title: 'Weekly shift notes summary' },
      },
    ]);
    expect(html).toContain('Weekly shift notes summary');
    expect(html).toContain('>Routine<');
    expect(html).toContain('title="Routine: Weekly shift notes summary"');
    expect(html).not.toContain('Read every shift note');
  });

  it('keeps an archived conversation out of the list, under a folded Archived heading', () => {
    const html = render([
      { sessionId: 's3', title: 'Still here', startedAt: now, lastAt: now, turnCount: 1 },
      {
        sessionId: 's4',
        title: 'Put away',
        startedAt: now,
        lastAt: now,
        turnCount: 1,
        archived: true,
      },
    ]);
    expect(html).toContain('Still here');
    expect(html).toContain('Archived (1)');
    expect(html).not.toContain('Put away');
  });

  it('leaves a conversation the person started unmarked', () => {
    const html = render([
      {
        sessionId: 's2',
        title: 'When is my next shift?',
        startedAt: now,
        lastAt: now,
        turnCount: 2,
      },
    ]);
    expect(html).toContain('When is my next shift?');
    expect(html).not.toContain('>Routine<');
  });
});
