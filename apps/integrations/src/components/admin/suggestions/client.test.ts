import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_DECISION_BATCH } from '@/lib/suggestions/types';
import { approveMany } from './client';

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, payload: {} }));

function answer(init: RequestInit | undefined) {
  const { items: sent } = JSON.parse(String(init?.body)) as { items: { id: string }[] };
  return Response.json({ decisions: sent.map(({ id }) => ({ id, ok: true, suggestion: { id } })) });
}

afterEach(() => vi.unstubAllGlobals());

describe('approveMany', () => {
  it('sends a whole count sheet in parts, in order', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => answer(init));
    vi.stubGlobal('fetch', fetch);
    const decisions = await approveMany(items(MAX_DECISION_BATCH + 1));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(decisions.map((d) => d.id)).toEqual(items(MAX_DECISION_BATCH + 1).map((i) => i.id));
  });

  it('keeps what an earlier part settled when a later one fails', async () => {
    const fetch = vi
      .fn(async (_url: string, init?: RequestInit) => answer(init))
      .mockImplementationOnce(async (_url, init) => answer(init))
      .mockImplementationOnce(async () => Response.json({ error: 'Down' }, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const decisions = await approveMany(items(MAX_DECISION_BATCH + 2));
    expect(decisions.filter((d) => d.ok)).toHaveLength(MAX_DECISION_BATCH);
    expect(decisions.slice(-2)).toEqual([
      { id: `s${MAX_DECISION_BATCH}`, ok: false, status: 503, error: 'Down' },
      { id: `s${MAX_DECISION_BATCH + 1}`, ok: false, status: 503, error: 'Down' },
    ]);
  });
});
