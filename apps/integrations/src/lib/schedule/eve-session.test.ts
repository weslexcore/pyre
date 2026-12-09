import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelEveTurn,
  classifyTailEvent,
  countEveSessionEvents,
  firstEventLine,
  readEveSessionTail,
  sendEveFollowUp,
} from './eve-session';

describe('classifyTailEvent', () => {
  it('reads a parked session as waiting', () => {
    expect(classifyTailEvent({ type: 'session.waiting', data: {} })).toEqual({ state: 'waiting' });
  });

  it.each(['session.completed', 'session.failed'])('%s means the session is gone', (type) => {
    expect(classifyTailEvent({ type })).toEqual({ state: 'gone' });
  });

  it.each(['turn.started', 'message.appended', 'action.result', 'step.completed'])(
    'a mid-turn tail event (%s) means the session is running',
    (type) => {
      expect(classifyTailEvent({ type })).toEqual({ state: 'running' });
    }
  );

  it('treats malformed events as gone', () => {
    expect(classifyTailEvent(null)).toEqual({ state: 'gone' });
    expect(classifyTailEvent({})).toEqual({ state: 'gone' });
    expect(classifyTailEvent('session.waiting')).toEqual({ state: 'gone' });
  });
});

describe('countEveSessionEvents', () => {
  const config = { baseUrl: 'https://agents.test', channelSecret: 'secret' };
  afterEach(() => vi.restoreAllMocks());

  it('reads the event count off the tail-index header', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { headers: { 'x-eve-stream-tail-index': '41' } }));
    expect(await countEveSessionEvents(config, 'sess_1')).toBe(42);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      'https://agents.test/eve/v1/session/sess_1/stream?startIndex=-1&includeTailIndex=1'
    );
  });

  it('is null when the session cannot be read or the header is missing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await countEveSessionEvents(config, 'sess_1')).toBeNull();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(''));
    expect(await countEveSessionEvents(config, 'sess_1')).toBeNull();
  });
});

describe('sendEveFollowUp', () => {
  const config = { baseUrl: 'https://agents.test', channelSecret: 'secret' };
  afterEach(() => vi.restoreAllMocks());

  it('posts the message to the session id with no continuation token', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{"ok":true}', { status: 202 }));
    expect(await sendEveFollowUp(config, 'sess_1', 'Swap Liz and Omar')).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://agents.test/eve/v1/session/sess_1');
    expect(JSON.parse(init.body as string)).toEqual({ message: 'Swap Liz and Omar' });
  });

  it('reports an ended session as gone so the caller starts fresh', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ ok: false, code: 'session_not_active' }, { status: 409 })
    );
    expect(await sendEveFollowUp(config, 'sess_1', 'hi')).toEqual({ ok: false, reason: 'gone' });
  });

  it('retries a session whose inbox is still opening', async () => {
    vi.useFakeTimers();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ code: 'session_not_ready' }, { status: 409 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 202 }));
    const sent = sendEveFollowUp(config, 'sess_1', 'hi');
    await vi.runAllTimersAsync();
    expect(await sent).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

describe('sendEveFollowUp turn policy', () => {
  const config = { baseUrl: 'https://agents.test', channelSecret: 'secret' };
  afterEach(() => vi.restoreAllMocks());

  it('sends turnPolicy only when asked, so a plain follow-up keeps the channel default', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}', { status: 202 }));
    await sendEveFollowUp(config, 'sess_1', 'Only upstairs', { turnPolicy: 'steer' });
    await sendEveFollowUp(config, 'sess_1', 'Next question');
    const bodies = fetch.mock.calls.map(([, init]) =>
      JSON.parse((init as RequestInit).body as string)
    );
    expect(bodies).toEqual([
      { message: 'Only upstairs', turnPolicy: 'steer' },
      { message: 'Next question' },
    ]);
  });
});

describe('cancelEveTurn', () => {
  const config = { baseUrl: 'https://agents.test', channelSecret: 'secret' };
  afterEach(() => vi.restoreAllMocks());

  it('posts the observed turn to the cancel route, never background tasks', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ ok: true, sessionId: 'sess_1', status: 'accepted' }, { status: 202 })
      );
    expect(await cancelEveTurn(config, 'sess_1', 'turn-4')).toEqual({
      ok: true,
      status: 'accepted',
    });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://agents.test/eve/v1/session/sess_1/cancel');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ turnId: 'turn-4' });
  });

  it('treats no active turn as success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ ok: true, status: 'no_active_turn' }, { status: 200 })
    );
    expect(await cancelEveTurn(config, 'sess_1')).toEqual({ ok: true, status: 'no_active_turn' });
  });

  it('reports a refusal or a network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('nope', { status: 500 }));
    expect(await cancelEveTurn(config, 'sess_1', 'turn-1')).toEqual({
      ok: false,
      detail: 'HTTP 500: nope',
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    expect(await cancelEveTurn(config, 'sess_1', 'turn-1')).toEqual({
      ok: false,
      detail: 'offline',
    });
  });
});

describe('firstEventLine', () => {
  it('skips the blank keep-alive line the stream opens with', () => {
    expect(firstEventLine('\n{"type":"session.waiting"}\n')).toBe('{"type":"session.waiting"}');
  });

  it('waits for a line to finish arriving, unless the stream has ended', () => {
    expect(firstEventLine('\n{"type":"sess')).toBeNull();
    expect(firstEventLine('{"type":"session.waiting"}', true)).toBe('{"type":"session.waiting"}');
    expect(firstEventLine('\n\n', true)).toBeNull();
  });
});

describe('readEveSessionTail', () => {
  const config = { baseUrl: 'https://agents.test', channelSecret: 'secret' };
  afterEach(() => vi.restoreAllMocks());

  it('reads a parked session as waiting past the leading blank line', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('\n{"type":"session.waiting","data":{}}\n')
    );
    expect(await readEveSessionTail(config, 'sess_1')).toEqual({ state: 'waiting' });
  });

  it('reads a session mid-turn as running', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('\n{"type":"message.appended","data":{}}\n')
    );
    expect(await readEveSessionTail(config, 'sess_1')).toEqual({ state: 'running' });
  });
});
