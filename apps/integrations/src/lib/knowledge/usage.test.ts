import { describe, expect, it } from 'vitest';
import { comparisonFromRows, formatCost, modelLabel, usageByTurn } from './usage';

describe('usageByTurn', () => {
  const call = (turn_id: string, cost_usd: number | null, helper: string | null = null) => ({
    session_id: 's',
    turn_id,
    model: helper ? 'anthropic/claude-haiku-5.5' : 'anthropic/claude-opus-5.5',
    helper,
    cost_usd,
  });

  it('adds up a question with its helpers, apart from other questions', () => {
    const usage = usageByTurn([
      call('1', 0.5),
      call('1', 0.25),
      call('1', 0.125, 'Vendor prices'),
      call('2', 1),
    ]);
    expect(usage.get('s 1')).toEqual({
      costUsd: 0.875,
      helpers: [{ title: 'Vendor prices', model: 'anthropic/claude-haiku-5.5', costUsd: 0.125 }],
    });
    expect(usage.get('s 2')?.costUsd).toBe(1);
  });

  it('has no cost, rather than zero, when none was reported', () => {
    expect(usageByTurn([call('1', null)]).get('s 1')?.costUsd).toBeNull();
  });
});

describe('labels', () => {
  it('names the models', () => {
    expect(modelLabel('anthropic/claude-haiku-5.5')).toBe('Haiku 5.5');
    expect(modelLabel('other/some-model')).toBe('some-model');
  });

  it('keeps small costs apart', () => {
    expect([1.239, 0.0314, 0.00421, 0, 0.00001].map(formatCost)).toEqual([
      '$1.24',
      '$0.031',
      '$0.0042',
      '$0',
      'under $0.0001',
    ]);
  });
});

describe('comparisonFromRows', () => {
  it('reads the rows, most used first, and anything else as none', () => {
    expect(
      comparisonFromRows([
        { model: 'a', answers: 2, median_seconds: 4.5, average_cost_usd: null },
        { model: 'b', answers: 9, median_seconds: 1, average_cost_usd: '0.01' },
      ])
    ).toEqual([
      { model: 'b', answers: 9, medianSeconds: 1, averageCostUsd: 0.01 },
      { model: 'a', answers: 2, medianSeconds: 4.5, averageCostUsd: null },
    ]);
    expect(comparisonFromRows(null)).toEqual([]);
  });
});
