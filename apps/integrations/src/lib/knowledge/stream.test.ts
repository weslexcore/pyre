import { describe, expect, it } from 'vitest';
import {
  type AskStreamEvent,
  catchUpEvent,
  createCatchUpState,
  createStreamReducerState,
  reduceStreamEvent,
  type UpstreamEvent,
} from './stream';

describe('reduceStreamEvent', () => {
  it('accumulates delta-only appends into the text of the block so far', () => {
    const state = createStreamReducerState();
    const append = (messageDelta: string) =>
      reduceStreamEvent({ type: 'message.appended', data: { messageDelta } }, 3, state);
    expect(append('Left')).toEqual({ type: 'delta', text: 'Left' });
    expect(append(' tub')).toEqual({ type: 'delta', text: 'Left tub' });
    expect(append('')).toBeNull();
  });

  it('starts the next block fresh after a completed one', () => {
    const state = createStreamReducerState();
    reduceStreamEvent(
      { type: 'message.appended', data: { messageDelta: 'Let me check.' } },
      1,
      state
    );
    reduceStreamEvent(
      { type: 'message.completed', data: { message: 'Let me check.', finishReason: 'tool-calls' } },
      2,
      state
    );
    expect(
      reduceStreamEvent({ type: 'message.appended', data: { messageDelta: 'Yes' } }, 3, state)
    ).toEqual({ type: 'delta', text: 'Yes' });
  });

  it('marks completed blocks with their finish reason', () => {
    expect(
      reduceStreamEvent(
        {
          type: 'message.completed',
          data: { message: 'Let me check.', finishReason: 'tool-calls' },
        },
        4
      )
    ).toEqual({ type: 'message', text: 'Let me check.', finishReason: 'tool-calls' });
  });

  it("reports a skill's tool as itself, not as the use_tool that ran it", () => {
    const calls = (input: unknown) =>
      reduceStreamEvent(
        {
          type: 'actions.requested',
          data: { actions: [{ kind: 'tool-call', callId: 'a', toolName: 'use_tool', input }] },
        },
        1
      );
    expect(calls({ tool: 'propose_shift_crew', input: { rationale: 'Swap' } })).toEqual({
      type: 'activity',
      calls: [{ callId: 'a', tool: 'propose_shift_crew', input: { rationale: 'Swap' } }],
    });
    expect(calls({ tool: 'get_segments' })).toMatchObject({
      calls: [{ tool: 'get_segments', input: {} }],
    });
  });

  it('reports the tools a step called with their inputs, skipping non-tool actions', () => {
    expect(
      reduceStreamEvent(
        {
          type: 'actions.requested',
          data: {
            actions: [
              { kind: 'load-skill', callId: 'a' },
              {
                kind: 'tool-call',
                callId: 'b',
                toolName: 'search_knowledge_base',
                input: { query: 'shock' },
              },
              { kind: 'tool-call', callId: 'c', toolName: 'read_sop', input: { slug: 'closing' } },
            ],
          },
        },
        5
      )
    ).toEqual({
      type: 'activity',
      calls: [
        { callId: 'b', tool: 'search_knowledge_base', input: { query: 'shock' } },
        { callId: 'c', tool: 'read_sop', input: { slug: 'closing' } },
      ],
    });
    expect(
      reduceStreamEvent(
        { type: 'actions.requested', data: { actions: [{ kind: 'load-skill' }] } },
        5
      )
    ).toBeNull();
  });

  it('reports a tool result with its output serialised', () => {
    expect(
      reduceStreamEvent(
        {
          type: 'action.result',
          data: {
            status: 'completed',
            result: {
              kind: 'tool-result',
              callId: 'b',
              toolName: 'read_sop',
              output: { title: 'Closing' },
            },
          },
        },
        6
      )
    ).toEqual({
      type: 'result',
      callId: 'b',
      status: 'completed',
      output: '{\n  "title": "Closing"\n}',
    });
  });

  it('marks a failed tool result with its error', () => {
    expect(
      reduceStreamEvent(
        {
          type: 'action.result',
          data: {
            status: 'failed',
            error: { code: 'tool_error', message: 'timeout' },
            result: { kind: 'tool-result', callId: 'b', toolName: 'read_sop', output: 'x' },
          },
        },
        6
      )
    ).toEqual({ type: 'result', callId: 'b', status: 'failed', output: 'x', error: 'timeout' });
    expect(
      reduceStreamEvent(
        {
          type: 'action.result',
          data: {
            status: 'completed',
            result: { kind: 'load-skill-result', callId: 'z', output: null },
          },
        },
        6
      )
    ).toBeNull();
  });

  it('keeps a completed reasoning block as a thought', () => {
    expect(
      reduceStreamEvent({ type: 'reasoning.completed', data: { reasoning: ' Check the log. ' } }, 7)
    ).toEqual({ type: 'thought', text: 'Check the log.' });
    expect(
      reduceStreamEvent({ type: 'reasoning.completed', data: { reasoning: '  ' } }, 7)
    ).toBeNull();
  });

  it('terminates on the turn boundary with the resume index', () => {
    expect(
      reduceStreamEvent({ type: 'session.waiting', data: { continuationToken: 'x' } }, 9)
    ).toEqual({
      type: 'done',
      status: 'waiting',
      nextIndex: 9,
    });
    expect(reduceStreamEvent({ type: 'turn.failed', data: { message: 'boom' } }, 9)).toEqual({
      type: 'done',
      status: 'failed',
      nextIndex: 9,
      error: 'boom',
    });
    expect(reduceStreamEvent({ type: 'session.completed' }, 9)).toEqual({
      type: 'done',
      status: 'gone',
      nextIndex: 9,
    });
  });

  it('names the turn when it starts and carries its id to the boundary', () => {
    const state = createStreamReducerState();
    expect(
      reduceStreamEvent({ type: 'turn.started', data: { turnId: 'turn-7' } }, 1, state)
    ).toEqual({ type: 'turn', turnId: 'turn-7' });
    expect(reduceStreamEvent({ type: 'session.waiting' }, 4, state)).toEqual({
      type: 'done',
      status: 'waiting',
      nextIndex: 4,
      turnId: 'turn-7',
    });
  });

  it('picks the turn id up from any turn-scoped event when the stream starts mid-turn', () => {
    const state = createStreamReducerState();
    reduceStreamEvent(
      { type: 'message.appended', data: { turnId: 'turn-3', messageDelta: 'Hi' } },
      12,
      state
    );
    expect(reduceStreamEvent({ type: 'turn.failed', data: { message: 'x' } }, 13, state)).toEqual({
      type: 'done',
      status: 'failed',
      nextIndex: 13,
      turnId: 'turn-3',
      error: 'x',
    });
  });

  it('ends a stopped turn as cancelled on the waiting event that follows it', () => {
    const state = createStreamReducerState();
    reduceStreamEvent({ type: 'turn.started', data: { turnId: 'turn-2' } }, 1, state);
    reduceStreamEvent({ type: 'message.appended', data: { messageDelta: 'Half an' } }, 2, state);
    // Not done yet: eve's session.waiting is the turn's real boundary.
    expect(
      reduceStreamEvent({ type: 'turn.cancelled', data: { turnId: 'turn-2' } }, 3, state)
    ).toBeNull();
    expect(reduceStreamEvent({ type: 'session.waiting' }, 4, state)).toEqual({
      type: 'done',
      status: 'cancelled',
      nextIndex: 4,
      turnId: 'turn-2',
    });
    // The next turn starts clean.
    reduceStreamEvent({ type: 'turn.started', data: { turnId: 'turn-3' } }, 5, state);
    expect(reduceStreamEvent({ type: 'session.waiting' }, 6, state)).toMatchObject({
      status: 'waiting',
      turnId: 'turn-3',
    });
  });

  it('ignores everything else', () => {
    expect(
      reduceStreamEvent({ type: 'reasoning.appended', data: { reasoningSoFar: 'hmm' } }, 1)
    ).toBeNull();
    expect(reduceStreamEvent({ type: 'step.started' }, 1)).toBeNull();
    expect(reduceStreamEvent({}, 1)).toBeNull();
  });
});

describe('catchUpEvent', () => {
  /** Run upstream events through the reducer and the catch-up, as the proxy does. */
  function replay(events: UpstreamEvent[], until: number) {
    const reducer = createStreamReducerState();
    const catchUp = createCatchUpState(until);
    const out: AskStreamEvent[][] = [];
    events.forEach((event, i) => {
      const index = i + 1;
      out.push(catchUpEvent(catchUp, event, index, reduceStreamEvent(event, index, reducer)));
    });
    return out;
  }

  const firstTurn: UpstreamEvent[] = [
    { type: 'turn.started' },
    { type: 'message.completed', data: { message: 'Old answer', finishReason: 'stop' } },
    { type: 'session.waiting' },
  ];

  it('holds the replay back and sends only the newest turn once it reaches the tail', () => {
    const events: UpstreamEvent[] = [
      ...firstTurn,
      { type: 'turn.started' },
      { type: 'message.appended', data: { messageDelta: 'Look' } },
      { type: 'message.appended', data: { messageDelta: 'ing' } },
      {
        type: 'actions.requested',
        data: { actions: [{ kind: 'tool-call', callId: 'c1', toolName: 'find_cards', input: {} }] },
      },
    ];
    const out = replay(events, events.length);
    expect(out.slice(0, -1).every((batch) => batch.length === 0)).toBe(true);
    // Runs of deltas collapse to the block so far.
    expect(out[out.length - 1]).toEqual([
      { type: 'delta', text: 'Looking' },
      { type: 'activity', calls: [{ callId: 'c1', tool: 'find_cards', input: {} }] },
    ]);
  });

  it('passes events straight through once caught up', () => {
    const events: UpstreamEvent[] = [
      { type: 'turn.started' },
      { type: 'message.completed', data: { message: 'New answer', finishReason: 'stop' } },
      { type: 'session.waiting' },
    ];
    const out = replay(events, 1);
    expect(out[0]).toEqual([]);
    expect(out[1]).toEqual([{ type: 'message', text: 'New answer', finishReason: 'stop' }]);
    expect(out[2]).toEqual([{ type: 'done', status: 'waiting', nextIndex: 3 }]);
  });

  it('replays a turn that finished while nobody watched, ending in done', () => {
    const out = replay(firstTurn, firstTurn.length);
    expect(out[2]).toEqual([
      { type: 'message', text: 'Old answer', finishReason: 'stop' },
      { type: 'done', status: 'waiting', nextIndex: 3 },
    ]);
  });

  it('keeps the newest turn’s id and replays a stopped turn as cancelled', () => {
    const events: UpstreamEvent[] = [
      { type: 'turn.started', data: { turnId: 'turn-1' } },
      { type: 'message.completed', data: { message: 'Old answer', finishReason: 'stop' } },
      { type: 'session.waiting' },
      { type: 'turn.started', data: { turnId: 'turn-2' } },
      { type: 'message.appended', data: { messageDelta: 'Half an answ' } },
      { type: 'turn.cancelled', data: { turnId: 'turn-2' } },
      { type: 'session.waiting' },
    ];
    const out = replay(events, events.length);
    expect(out[out.length - 1]).toEqual([
      { type: 'turn', turnId: 'turn-2' },
      { type: 'delta', text: 'Half an answ' },
      { type: 'done', status: 'cancelled', nextIndex: 7, turnId: 'turn-2' },
    ]);
  });

  it('streams live from the start when the session has no events yet', () => {
    const out = replay(firstTurn, 0);
    expect(out[1]).toEqual([{ type: 'message', text: 'Old answer', finishReason: 'stop' }]);
  });
});
