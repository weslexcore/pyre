import { describe, expect, it } from 'vitest';
import { isLocalId, pausesQueue, positionFor, sortQueue } from './queue';

describe('sortQueue', () => {
  it('puts messages in send order: position, then oldest first', () => {
    expect(
      sortQueue([
        { id: 'c', text: 'third', position: 2, created_at: '2026-12-09T10:00:00Z' },
        {
          id: 'b',
          text: 'second (same slot, later)',
          position: 1,
          created_at: '2026-12-09T10:02:00Z',
        },
        {
          id: 'a',
          text: 'first (same slot, earlier)',
          position: 1,
          created_at: '2026-12-09T10:01:00Z',
        },
        {
          id: 'z',
          text: 'put back at the front',
          position: -1,
          created_at: '2026-12-09T10:05:00Z',
        },
      ]).map((m) => m.id)
    ).toEqual(['z', 'a', 'b', 'c']);
  });
});

describe('positionFor', () => {
  it('queues after the last message, or before the first when going back to the front', () => {
    expect(positionFor([])).toBe(0);
    expect(positionFor([], true)).toBe(0);
    expect(positionFor([0, 1, 2])).toBe(3);
    expect(positionFor([0, 1, 2], true)).toBe(-1);
    expect(positionFor([-1, 4], true)).toBe(-2);
  });
});

describe('pausesQueue', () => {
  it('keeps going after an answer, and waits after Stop or a failure', () => {
    expect(pausesQueue('answered')).toBe(false);
    expect(pausesQueue('stopped')).toBe(true);
    expect(pausesQueue('failed')).toBe(true);
  });
});

describe('isLocalId', () => {
  it('tells a message not stored yet from a stored one', () => {
    expect(isLocalId('local-3')).toBe(true);
    expect(isLocalId('6b1e9f9c-6f3a-4a43-9e57-1b6b5f0a2d11')).toBe(false);
  });
});
