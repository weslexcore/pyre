// What a model call used is logged with its cached input, and a database that
// does not have those columns yet still gets the call and its cost.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const upsert = vi.fn(async (_row: unknown, _options: unknown) => ({ error: null }));
const update = vi.fn((_change: unknown) => updated);
let updateError: { message: string } | null = null;
const updated = {
  eq: () => updated,
  // biome-ignore lint/suspicious/noThenProperty: a Supabase query is awaited like this.
  then: (done: (result: unknown) => void) => done({ error: updateError }),
};
vi.mock('../agent/lib/db', () => ({ getDb: () => ({ from: () => ({ upsert, update }) }) }));

const { auditModelCall } = await import('../agent/lib/knowledge/audit');

const call = (usage: object) => ({ key: 'step:0', model: 'anthropic/claude-sonnet-5.6', usage });

beforeEach(() => {
  upsert.mockClear();
  update.mockClear();
  updateError = null;
});

describe('auditModelCall', () => {
  it('keeps what was read from and written to the cache', async () => {
    await auditModelCall('s', 't', call({ inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 9 }));
    expect(update).toHaveBeenCalledWith({ cache_read_tokens: 0, cache_write_tokens: 9 });
  });

  it('writes nothing about the cache when it was not reported', async () => {
    await auditModelCall('s', 't', call({ inputTokens: 10 }));
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });

  it('logs the call without the cache columns, and does not throw', async () => {
    updateError = { message: 'column "cache_read_tokens" does not exist' };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await auditModelCall('s', 't', call({ inputTokens: 10, costUsd: 0.5, cacheReadTokens: 4 }));
    expect(upsert.mock.calls[0][0]).toMatchObject({ cost_usd: 0.5, input_tokens: 10 });
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('cache_read_tokens');
    expect(warned).toHaveBeenCalled();
    warned.mockRestore();
  });
});
