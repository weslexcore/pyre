import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  draftWeeksByTurn,
  proposalIdsOf,
  RoutineBanner,
  relativizeDashboardLinks,
  suggestionsByTurnOf,
  turnFromHistory,
} from './SopAsk';

describe('turnFromHistory', () => {
  const base = {
    id: 'row-1',
    question: 'When was the left tub last shocked?',
    answer: null,
    status: 'answered' as const,
    error: null,
    trail: [],
    askedAt: '2026-09-02T12:00:00Z',
  };

  it('shows an answered question as a finished turn', () => {
    const turn = turnFromHistory({
      ...base,
      answer: 'Yesterday, per the [water log](/admin/water).',
    });
    expect(turn).toMatchObject({
      id: 'row-1',
      question: base.question,
      answer: 'Yesterday, per the [water log](/admin/water).',
      status: 'done',
      live: '',
      trail: [],
      trailOpen: false,
    });
    expect(turn.error).toBeUndefined();
  });

  it('carries the stored trail, closed by default', () => {
    const trail = [
      { kind: 'thought' as const, text: 'Let me check.' },
      {
        kind: 'tool' as const,
        callId: 'a',
        tool: 'read_sop',
        input: { slug: 'closing' },
        status: 'completed' as const,
      },
    ];
    const turn = turnFromHistory({ ...base, answer: 'x', trail });
    expect(turn.trail).toEqual(trail);
    expect(turn.trailOpen).toBe(false);
  });

  it('carries a failed turn as an error with its detail', () => {
    const turn = turnFromHistory({ ...base, status: 'failed', error: 'tool_error: timeout' });
    expect(turn.status).toBe('error');
    expect(turn.error).toBe('tool_error: timeout');
  });

  it('gives a failed turn without detail a generic error', () => {
    expect(turnFromHistory({ ...base, status: 'failed' }).error).toBe('The assistant hit an error');
  });

  it('keeps a failed turn that still got an answer as answered', () => {
    const turn = turnFromHistory({
      ...base,
      status: 'failed',
      answer: 'Partial answer',
      error: 'x',
    });
    expect(turn.status).toBe('done');
    expect(turn.error).toBeUndefined();
  });

  it.each(['pending', 'cancelled'] as const)('marks an unanswered %s turn as empty', (status) => {
    expect(turnFromHistory({ ...base, status }).status).toBe('empty');
  });

  it('shows a stopped turn’s saved text, marked Stopped', () => {
    const turn = turnFromHistory({ ...base, status: 'cancelled', answer: 'The first steps are' });
    expect(turn).toMatchObject({ status: 'done', answer: 'The first steps are', stopped: true });
    const empty = turnFromHistory({ ...base, status: 'cancelled' });
    expect(empty).toMatchObject({ status: 'empty', stopped: true });
    expect(turnFromHistory({ ...base, answer: 'x' }).stopped).toBeUndefined();
  });

  it('carries who sent a question into a shared conversation', () => {
    expect(turnFromHistory({ ...base, answer: 'x', sentBy: 'sam@pyre.test' }).sentBy).toBe(
      'sam@pyre.test'
    );
    expect(turnFromHistory({ ...base, answer: 'x' }).sentBy).toBeUndefined();
  });

  it('carries the names of the files sent with a question', () => {
    expect(turnFromHistory({ ...base, answer: 'x', files: [{ name: 'tub.png' }] }).files).toEqual([
      { name: 'tub.png' },
    ]);
    expect(turnFromHistory({ ...base, answer: 'x' }).files).toBeUndefined();
  });

  it('carries the passages quoted with a question', () => {
    const turn = turnFromHistory({ ...base, answer: 'x', quotes: ['Shock the tub weekly'] });
    expect(turn.quotes).toEqual(['Shock the tub weekly']);
    expect(turnFromHistory({ ...base, answer: 'x', quotes: [] }).quotes).toBeUndefined();
  });

  it('keeps the question and carries messages sent while it was answered', () => {
    const turn = turnFromHistory({ ...base, answer: 'x', steers: ['Only the left tub'] });
    expect(turn.question).toBe(base.question);
    expect(turn.steers).toEqual(['Only the left tub']);
    expect(turnFromHistory({ ...base, answer: 'x', steers: [] }).steers).toBeUndefined();
  });

  it('labels a row whose question was never recorded', () => {
    expect(turnFromHistory({ ...base, question: '' }).question).toBe('(question not recorded)');
  });
});

describe('relativizeDashboardLinks', () => {
  it('makes absolute dashboard links relative so the peek modal recognises them', () => {
    expect(
      relativizeDashboardLinks('See [closing](https://staff.pyresauna.com/admin/sops/closing).')
    ).toBe('See [closing](/admin/sops/closing).');
  });

  it('leaves other links alone', () => {
    expect(relativizeDashboardLinks('[site](https://pyresauna.com/about)')).toBe(
      '[site](https://pyresauna.com/about)'
    );
  });
});

describe('proposalIdsOf', () => {
  it('finds the proposals a turn made, in order, ignoring failed and other calls', () => {
    const tool = (tool: string, status: 'completed' | 'failed', output?: string) => ({
      kind: 'tool' as const,
      callId: tool,
      tool,
      input: {},
      status,
      output,
    });
    expect(
      proposalIdsOf([
        { kind: 'thought', text: 'Checking the board.' },
        tool('read_board', 'completed', '{"board":{}}'),
        tool('propose_card', 'completed', '{"proposal":{"id":"a1"}}'),
        tool('propose_comment', 'failed', '{"proposal":{"id":"nope"}}'),
        tool('propose_card_update', 'completed', '{"error":"No column"}'),
        tool('propose_board', 'completed', '{"proposal":{"id":"b2"}}'),
      ])
    ).toEqual(['a1', 'b2']);
  });
});

describe('RoutineBanner', () => {
  const origin = {
    routineId: 'r1',
    title: 'Weekly shift notes summary',
    trigger: 'scheduled' as const,
    ranAt: '2026-10-19T12:00:00Z',
    schedule: 'Mondays at 8am',
    enabled: true,
    prompt: 'Summarize the week',
  };

  it('says which routine ran it, when, and on what schedule', () => {
    const html = renderToStaticMarkup(<RoutineBanner routine={origin} />);
    expect(html).toContain('Weekly shift notes summary');
    expect(html).toContain('Ran on its schedule Mon, Oct 19, 8:00 AM');
    expect(html).toContain('Mondays at 8am');
    expect(html).toContain('href="/admin/ask/routines"');
  });

  it('says so when it was run by hand, paused, or deleted since', () => {
    expect(
      renderToStaticMarkup(
        <RoutineBanner routine={{ ...origin, trigger: 'manual', enabled: false }} />
      )
    ).toMatch(/Run by hand.*\(paused\)/);
    const gone = renderToStaticMarkup(
      <RoutineBanner routine={{ ...origin, routineId: null, schedule: null, enabled: false }} />
    );
    expect(gone).toContain('has since been deleted');
    expect(gone).not.toContain('Manage routine');
  });
});

describe('turnFromHistory across sessions', () => {
  it('marks the question a new session picked the conversation back up on', () => {
    const base = {
      id: 'row-2',
      question: 'And tomorrow?',
      answer: 'Same as today.',
      status: 'answered' as const,
      error: null,
      trail: [],
      askedAt: '2026-10-16T12:00:00Z',
    };
    expect(turnFromHistory({ ...base, continuesConversation: true }).continued).toBe(true);
    expect(turnFromHistory(base).continued).toBeUndefined();
  });
});

describe('suggestionsByTurnOf', () => {
  const made = (tool: string, id: string) => ({
    kind: 'tool' as const,
    callId: `${tool}-${id}`,
    tool,
    input: {},
    status: 'completed' as const,
    output: JSON.stringify({ suggestion: { id } }),
  });
  const turn = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    trail: [],
    status: 'done' as const,
    ...extra,
  });
  const items = [{ id: 'filed' }, { id: 'brought' }, { id: 'stray' }];

  it('keeps one card per suggestion, under the latest turn that touched it', () => {
    const placed = suggestionsByTurnOf(
      [
        turn('t1', { trail: [made('suggest_sop_edit', 'filed')] }),
        turn('t2', { aboutIds: ['brought'] }),
        turn('t3', { trail: [made('revise_suggestion', 'brought')] }),
      ],
      items
    );
    expect(placed.get('t1')).toEqual([{ id: 'filed' }]);
    expect(placed.get('t2')).toBeUndefined();
    // The revised one moved down to the revision; the unaccounted one lands on the last answer.
    expect(placed.get('t3')).toEqual([{ id: 'brought' }, { id: 'stray' }]);
  });

  it('shows one brought into the chat under its message while the answer is written', () => {
    const placed = suggestionsByTurnOf(
      [turn('t1', { aboutIds: ['brought'], status: 'streaming' })],
      items
    );
    expect(placed.get('t1')).toEqual([{ id: 'brought' }]);
  });

  it('leaves out the ones waiting on a message not sent yet', () => {
    const placed = suggestionsByTurnOf([turn('t1')], items, ['brought']);
    expect(placed.get('t1')).toEqual([{ id: 'filed' }, { id: 'stray' }]);
  });
});

describe('draftWeeksByTurn', () => {
  const step = (tool: string, weekStart: string, output: string) => ({
    kind: 'tool' as const,
    callId: `${tool}-${weekStart}`,
    tool,
    input: { weekStart },
    status: 'completed' as const,
    output,
  });

  it('puts each week under the latest turn that started or revised it', () => {
    const byTurn = draftWeeksByTurn([
      { id: 't1', trail: [step('draft_schedule', '2026-11-30', '{"started": true}')] },
      { id: 't2', trail: [step('get_schedule_draft', '2026-11-30', '{}')] },
      {
        id: 't3',
        trail: [
          step('revise_schedule_draft', '2026-11-30', '{"started": true}'),
          step('draft_schedule', '2026-12-07', '{"error": "busy"}'),
        ],
      },
    ]);
    expect(byTurn.get('t1')).toBeUndefined();
    expect(byTurn.get('t3')).toEqual(['2026-11-30']);
  });
});
