import { describe, expect, it } from 'vitest';
import { type SeenTyping, TYPING_STALE_MS, typingLabel, typingNow } from './chatTyping';

const ME = 'me@pyre.test';
const SAM = 'sam@pyre.test';
const entry = (email: string, typing: boolean, at: number, ref: string) => ({
  email,
  typing,
  at,
  presence_ref: ref,
});

describe('typingNow', () => {
  it('names the other people typing, each once, and never the viewer', () => {
    const presence = {
      a: [entry(SAM, true, 10, '1')],
      b: [entry(SAM, true, 12, '2')],
      c: [entry('ana@pyre.test', false, 5, '3')],
      d: [entry(ME, true, 9, '4')],
    };
    expect(typingNow(presence, ME, new Map(), 1000)).toEqual([SAM]);
  });

  it('goes by the newest announcement: an older "typing" left behind does not count', () => {
    const presence = { a: [entry(SAM, true, 10, '1'), entry(SAM, false, 20, '2')] };
    expect(typingNow(presence, ME, new Map(), 1000)).toEqual([]);
  });

  it('drops an announcement that was never taken back, and picks it up again when refreshed', () => {
    const seen: SeenTyping = new Map();
    const presence = { a: [entry(SAM, true, 10, '1')] };
    expect(typingNow(presence, ME, seen, 1000)).toEqual([SAM]);
    expect(typingNow(presence, ME, seen, 1000 + TYPING_STALE_MS - 1)).toEqual([SAM]);
    expect(typingNow(presence, ME, seen, 1000 + TYPING_STALE_MS)).toEqual([]);
    const refreshed = { a: [entry(SAM, true, 11, '2')] };
    expect(typingNow(refreshed, ME, seen, 1000 + TYPING_STALE_MS + 5)).toEqual([SAM]);
  });

  it('forgets people who left the channel', () => {
    const seen: SeenTyping = new Map();
    typingNow({ a: [entry(SAM, true, 10, '1')] }, ME, seen, 1000);
    expect(typingNow({}, ME, seen, 1001)).toEqual([]);
    expect(seen.size).toBe(0);
  });
});

describe('typingLabel', () => {
  it('names one or two people and counts more', () => {
    expect(typingLabel(['Sam'])).toBe('Sam is typing');
    expect(typingLabel(['Sam', 'Ana'])).toBe('Sam and Ana are typing');
    expect(typingLabel(['Sam', 'Ana', 'Jo'])).toBe('3 people are typing');
  });
});
