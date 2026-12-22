// What Pyre Agent's answers cost, for the question log: the model names, the
// cost of one question from its model calls (public.knowledge_model_calls),
// and how money reads on the page. Client-bundle-safe.

export interface ModelCallRow {
  session_id: string;
  turn_id: string;
  model: string;
  /** What a helper was asked to do; null for the agent's own calls. */
  helper: string | null;
  cost_usd: number | null;
}

export interface TurnUsage {
  /** Null when nothing said what it cost. */
  costUsd: number | null;
  /** Parts of the work handed to helpers, with the model each ran on. */
  helpers: { title: string; model: string; costUsd: number | null }[];
}

/** One model's line in the comparison (public.knowledge_model_comparison). */
export interface ModelComparison {
  model: string;
  answers: number;
  medianSeconds: number | null;
  averageCostUsd: number | null;
}

/** "anthropic/claude-haiku-5.5" as "Haiku 5.5"; anything else without its provider. */
export function modelLabel(model: string): string {
  const name = model.slice(model.lastIndexOf('/') + 1);
  const claude = /^claude-([a-z]+)-([\d.]+)$/.exec(name);
  return claude ? `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}` : name;
}

/** "$1.24", "$0.031", "$0.0042": enough digits to tell two small costs apart. */
export function formatCost(usd: number): string {
  if (usd === 0) return '$0';
  if (usd < 0.0001) return 'under $0.0001';
  return `$${usd.toFixed(usd >= 1 ? 2 : usd >= 0.01 ? 3 : 4)}`;
}

export function formatSeconds(seconds: number): string {
  return seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(1)} s`;
}

export function turnKey(row: { session_id: string; turn_id: string }): string {
  return `${row.session_id} ${row.turn_id}`;
}

/** Model calls added up per question, by turnKey. */
export function usageByTurn(calls: readonly ModelCallRow[]): Map<string, TurnUsage> {
  const turns = new Map<string, TurnUsage>();
  for (const call of calls) {
    const key = turnKey(call);
    const turn = turns.get(key) ?? { costUsd: null, helpers: [] };
    const cost = call.cost_usd === null ? null : Number(call.cost_usd);
    if (cost !== null) turn.costUsd = (turn.costUsd ?? 0) + cost;
    if (call.helper !== null) {
      turn.helpers.push({ title: call.helper, model: call.model, costUsd: cost });
    }
    turns.set(key, turn);
  }
  return turns;
}

/** The models, most used first, from the comparison's rows. */
export function comparisonFromRows(rows: unknown): ModelComparison[] {
  if (!Array.isArray(rows)) return [];
  const number = (value: unknown) => {
    const n = value === null || value === undefined ? Number.NaN : Number(value);
    return Number.isFinite(n) ? n : null;
  };
  return rows
    .filter((row) => typeof row?.model === 'string')
    .map((row) => ({
      model: row.model as string,
      answers: number(row.answers) ?? 0,
      medianSeconds: number(row.median_seconds),
      averageCostUsd: number(row.average_cost_usd),
    }))
    .sort((a, b) => b.answers - a.answers);
}
