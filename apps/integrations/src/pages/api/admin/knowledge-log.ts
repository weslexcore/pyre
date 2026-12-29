// The knowledge assistant's audit log, for admins: every question staff
// asked (/admin/ask), the access the assistant had on their behalf, the
// tools it called, and the answer. Rows are written by pyre-agents itself
// (public.knowledge_queries); this route only reads them, newest first,
// with an optional filter on who asked (`asker`, once per person) and a before-cursor for paging. Each row says
// which model answered and what it cost, and the first page brings the models
// side by side over the last month.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { APIRoute } from 'astro';
import { requireAdmin } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { dbError, json } from '@/lib/http/route';
import { steersFromJson } from '@/lib/knowledge/history';
import { trailFromJson } from '@/lib/knowledge/trail';
import {
  comparisonFromRows,
  type ModelCallRow,
  type TurnUsage,
  turnKey,
  usageByTurn,
} from '@/lib/knowledge/usage';
import { getPeopleNames } from '@/lib/sops/people';

export const prerender = false;

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 200;

export interface KnowledgeQueryRow {
  id: string;
  session_id: string;
  turn_id: string;
  asked_by: string;
  viewer_scope: {
    role?: string;
    email?: string;
    shiftNotes?: 'all' | 'mine' | null;
    incidents?: 'all' | 'mine' | null;
    water?: boolean;
  };
  question: string;
  answer: string | null;
  tool_calls: Array<{ tool: string; input: Record<string, unknown> }>;
  trail: unknown;
  steers: unknown;
  status: 'pending' | 'answered' | 'failed' | 'cancelled';
  error: string | null;
  asked_at: string;
  answered_at: string | null;
}

/** How far back the models are compared. */
const COMPARISON_DAYS = 30;
/** Rows whose model calls are read at once: a page of calls is capped at 1000. */
const USAGE_CHUNK = 40;

interface TurnModel extends TurnUsage {
  model: string | null;
}

/**
 * Which model answered each row, and its cost, by row id. Read apart from the
 * rows themselves, and empty when it cannot be, so the log works before the
 * migration that keeps these is applied.
 */
async function modelsOf(
  db: SupabaseClient,
  rows: readonly KnowledgeQueryRow[]
): Promise<Map<string, TurnModel>> {
  const chunks: KnowledgeQueryRow[][] = [];
  for (let i = 0; i < rows.length; i += USAGE_CHUNK) chunks.push(rows.slice(i, i + USAGE_CHUNK));
  const found = await Promise.all(
    chunks.map(async (chunk) => {
      const [models, calls] = await Promise.all([
        db
          .from('knowledge_queries')
          .select('id, model')
          .in(
            'id',
            chunk.map((row) => row.id)
          ),
        db
          .from('knowledge_model_calls')
          .select('session_id, turn_id, model, helper, cost_usd')
          .in('session_id', [...new Set(chunk.map((row) => row.session_id))])
          .in('turn_id', [...new Set(chunk.map((row) => row.turn_id))]),
      ]);
      const modelById = new Map(
        ((models.data ?? []) as { id: string; model: string | null }[]).map((r) => [r.id, r.model])
      );
      const usage = usageByTurn((calls.data ?? []) as ModelCallRow[]);
      return chunk.map((row): [string, TurnModel] => [
        row.id,
        {
          model: modelById.get(row.id) ?? null,
          ...(usage.get(turnKey(row)) ?? { costUsd: null, helpers: [] }),
        },
      ]);
    })
  );
  return new Map(found.flat());
}

export const GET: APIRoute = async ({ cookies, request }) => {
  const gate = await requireAdmin(cookies);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const url = new URL(request.url);
  const limitParam = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
  const limit = Number.isFinite(limitParam)
    ? Math.min(Math.max(limitParam, 1), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const before = url.searchParams.get('before');
  const asked = url.searchParams
    .getAll('asker')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

  let query = db
    .from('knowledge_queries')
    .select(
      'id, session_id, turn_id, asked_by, viewer_scope, question, answer, tool_calls, trail, steers, status, error, asked_at, answered_at'
    )
    .order('asked_at', { ascending: false })
    .limit(limit + 1);
  if (before && !Number.isNaN(Date.parse(before))) query = query.lt('asked_at', before);
  if (asked.length > 0) query = query.in('asked_by', asked);

  const { data, error } = await query;
  if (error) return dbError(error);

  const rows = (data ?? []) as KnowledgeQueryRow[];
  const shown = rows.slice(0, limit);
  const [models, comparison] = await Promise.all([
    modelsOf(db, shown),
    before
      ? null
      : db.rpc('knowledge_model_comparison', {
          since: new Date(Date.now() - COMPARISON_DAYS * 86_400_000).toISOString(),
        }),
  ]);
  const page = shown.map((row) => ({
    ...row,
    usage: models.get(row.id) ?? { model: null, costUsd: null, helpers: [] },
    trail: trailFromJson(row.trail),
    steers: steersFromJson(row.steers),
  }));
  const people = await getPeopleNames(page.map((r) => r.asked_by));

  // Everyone who has asked, for the filter — distinct askers over the log.
  const { data: askers, error: askersError } = await db
    .from('knowledge_queries')
    .select('asked_by')
    .neq('asked_by', '')
    .order('asked_by');
  if (askersError) return dbError(askersError);
  const askerEmails = [...new Set((askers ?? []).map((r) => (r as { asked_by: string }).asked_by))];
  const askerNames = await getPeopleNames(askerEmails);

  return json({
    rows: page,
    hasMore: rows.length > limit,
    people: { ...askerNames, ...people },
    askers: askerEmails,
    models: comparisonFromRows(comparison?.data),
  });
};
