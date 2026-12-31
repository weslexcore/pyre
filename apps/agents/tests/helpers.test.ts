// The delegate tool's helpers: what each may read, the model each runs on, and
// what comes back when one fails. The model loop itself is injected.

import { describe, expect, it, vi } from 'vitest';
import {
  type DelegateContext,
  delegate,
  delegateInput,
  gatewayCost,
  type HelperTask,
  helperLevel,
  recordTools,
  type RunHelper,
} from '../agent/lib/knowledge/helpers';
import { DEFAULT_KNOWLEDGE_SCOPE } from '../agent/lib/role';

const task = (over: Partial<HelperTask> = {}): HelperTask => ({
  title: 'Vendor prices',
  task: 'Find the current price of eucalyptus oil at two vendors.',
  where: 'pyre',
  intelligence: 'low',
  ...over,
});

const context = (run: RunHelper, over: Partial<DelegateContext> = {}): DelegateContext => ({
  scope: { ...DEFAULT_KNOWLEDGE_SCOPE, web: true },
  ceiling: 'high',
  today: '2026-12-20',
  webTools: () => ({}),
  onUsage: async () => {},
  run,
  ...over,
});

describe('helperLevel', () => {
  it('never goes above the level of the message', () => {
    expect(helperLevel('high', 'low')).toBe('low');
    expect(helperLevel('high', 'medium')).toBe('medium');
    expect(helperLevel('low', 'high')).toBe('low');
  });
});

describe('gatewayCost', () => {
  it('reads the cost as the gateway sends it, and nothing else', () => {
    expect(gatewayCost({ gateway: { cost: '0.0123' } })).toBe(0.0123);
    expect(gatewayCost({ gateway: { cost: 0 } })).toBe(0);
    expect(gatewayCost({ gateway: { cost: 'free' } })).toBeUndefined();
    expect(gatewayCost({ gateway: {} })).toBeUndefined();
    expect(gatewayCost(undefined)).toBeUndefined();
  });
});

describe('delegate', () => {
  it('runs the helpers at the same time, each on its own model', async () => {
    let running = 0;
    let most = 0;
    const models: string[] = [];
    const run: RunHelper = async ({ model }) => {
      models.push(model);
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return 'Found it.';
    };
    const result = await delegate([task(), task({ intelligence: 'high' })], context(run));
    expect(most).toBe(2);
    expect(models[0]).toContain('haiku');
    expect(models[1]).toContain('opus');
    expect(result.reports).toEqual([
      { title: 'Vendor prices', intelligence: 'low', report: 'Found it.' },
      { title: 'Vendor prices', intelligence: 'high', report: 'Found it.' },
    ]);
  });

  it('keeps the other reports, and what was spent, when one fails', async () => {
    const run: RunHelper = async ({ prompt }, onUsage) => {
      onUsage({ costUsd: 0.25, inputTokens: 10, cacheWriteTokens: 8 });
      onUsage({ costUsd: 0.5, inputTokens: 5, outputTokens: 2, cacheReadTokens: 4 });
      if (prompt.includes('break')) throw new Error('no route');
      return 'Found it.';
    };
    const onUsage = vi.fn(async () => {});
    const { reports } = await delegate(
      [task({ task: 'This one is going to break, sorry.' }), task()],
      context(run, { onUsage })
    );
    expect(reports[0]).toMatchObject({ error: 'It failed: no route' });
    expect(reports[1]).toMatchObject({ report: 'Found it.' });
    expect(onUsage).toHaveBeenCalledTimes(2);
    expect(onUsage).toHaveBeenCalledWith(0, expect.anything(), expect.stringContaining('haiku'), {
      costUsd: 0.75,
      inputTokens: 15,
      outputTokens: 2,
      cacheReadTokens: 4,
      cacheWriteTokens: 8,
    });
  });

  it('stops a helper that takes too long', async () => {
    const run: RunHelper = (_request, _onUsage, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    const { reports } = await delegate([task()], context(run, { timeoutMs: 5 }));
    expect(reports[0].error).toBe('It ran out of time.');
  });

  it('ends with the turn when the person presses Stop', async () => {
    const stop = new AbortController();
    const run: RunHelper = async () => {
      stop.abort();
      throw new Error('stopped');
    };
    await expect(delegate([task()], context(run, { signal: stop.signal }))).rejects.toThrow();
  });

  it('sends nobody to the web without web access, or with an email address', async () => {
    const run = vi.fn<RunHelper>(async () => 'Found it.');
    const off = await delegate(
      [task({ where: 'web' })],
      context(run, { scope: { ...DEFAULT_KNOWLEDGE_SCOPE, web: false } })
    );
    expect(off.reports[0].error).toBeTruthy();
    const email = await delegate(
      [task({ where: 'web', task: 'Find out who someone@example.com is, please.' })],
      context(run)
    );
    expect(email.reports[0].error).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it('gives a helper the records or the web, never both', async () => {
    const seen: string[][] = [];
    const run: RunHelper = async ({ tools }) => {
      seen.push(Object.keys(tools));
      return 'Found it.';
    };
    const web = { search_web: {} } as never;
    await delegate([task(), task({ where: 'web' })], context(run, { webTools: () => web }));
    expect(seen[0]).not.toContain('search_web');
    expect(seen[1]).toEqual(['search_web']);
  });
});

describe('what a helper can do', () => {
  it('only reads', () => {
    const names = Object.keys(recordTools(DEFAULT_KNOWLEDGE_SCOPE, new AbortController().signal));
    expect(names.filter((name) => !/^(search|list|read|get|find)_/.test(name))).toEqual([]);
  });

  it('is at most five at a time', () => {
    expect(delegateInput.safeParse({ tasks: Array(5).fill(task()) }).success).toBe(true);
    expect(delegateInput.safeParse({ tasks: Array(6).fill(task()) }).success).toBe(false);
  });
});
