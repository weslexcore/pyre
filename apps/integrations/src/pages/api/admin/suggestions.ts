// Agent suggestions, for the people who decide them: admins (who review them
// inline on Shift Notes) and anyone granted the Suggestions page. A
// customer-email suggestion (a journey, newsletter or campaign change) can
// also be edited, approved, dismissed or rebased, one at a time, by whoever
// holds the page it lands on (lib/pyre-agent/suggestions canDecideSuggestion)
// — that is how Pyre Agent's chat card decides it. The inbox, batches and
// re-runs stay with the deciders.
// Suggestions are proposals about other people's notes and the team's
// boards and SOPs, and nothing an agent proposes happens until someone
// approves it here. See lib/suggestions for the lifecycle.
//
//   GET ?source=shift_note&ids=a,b  → { suggestions: { [id]: SuggestionView[] },
//                                       runs: { [id]: RunView }, results, targets }
//   GET ?status=pending|decided&kind=&sourceType=&limit=
//                                    → { suggestions, sources, results, targets, people }  (the inbox)
//   GET ?count=1                     → { pending }
//   GET ?context=boards              → { boards, owners, dueDays } (the card editor's pickers)
//   GET ?context=sop&id=<uuid>       → { sop } (current text, for the diff)
//   GET ?context=inventory           → { items } (active items, for the count editor's item picker)
//   PATCH { id, payload }            → { suggestion }  (save a working copy)
//   POST { action: 'approve', id, payload?, note? } → { suggestion, result }
//   POST { action: 'approve_many', items: [{ id, payload? }], note? }
//                                    → { decisions: [{ id, ok, suggestion?, result?, error? }] }
//                                      (each approved on its own; one failing leaves the rest)
//   POST { action: 'dismiss', id, note? }           → { suggestion }
//   POST { action: 'rebase', id }                   → { suggestion } | 409 { detail }
//   POST { action: 'suggest', sourceType, sourceId } → 202 { run }
//
// Mutations are CSRF-guarded in-route via assertSameOrigin.

import type { APIRoute } from 'astro';
import { SUGGESTIONS_HREF } from '@/components/admin/adminTools';
import {
  type AdminGate,
  assertSameOrigin,
  requireAdminOrPage,
  requireStaff,
} from '@/lib/auth/admin';
import { listAssignable } from '@/lib/boards/people';
import type { AgentSuggestionRow, AgentSuggestionRunRow, BoardFieldRow } from '@/lib/db';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { dbError, json } from '@/lib/http/route';
import { canDecideSuggestion, canDecideSuggestions } from '@/lib/pyre-agent/suggestions';
import { getSetting } from '@/lib/settings/store';
import { getPeopleNames } from '@/lib/sops/people';
import {
  approveSuggestion,
  approveSuggestions,
  type DecisionResult,
  dismissSuggestion,
  editSuggestion,
  MAX_BATCH,
  rebaseSuggestion,
} from '@/lib/suggestions/approve';
import { dispatchSuggestion } from '@/lib/suggestions/dispatch';
import { createManualRun, latestRuns, runState } from '@/lib/suggestions/runs';
import { suggesterConfigured } from '@/lib/suggestions/session';
import { type SourceRecord, SUGGESTION_SOURCES } from '@/lib/suggestions/sources';
import {
  countPending,
  type InboxFilter,
  listForSources,
  listInbox,
  resolveLinks,
} from '@/lib/suggestions/store';
import {
  type InventoryOption,
  isSuggestionKind,
  isSuggestionSourceType,
  isUuid,
  MAX_DECISION_NOTE,
  type RunView,
  type SourceSummary,
  type SuggestionView,
} from '@/lib/suggestions/types';

export const prerender = false;

const MAX_IDS = 100;
const INBOX_LIMIT = 100;

function toRunView(run: AgentSuggestionRunRow): RunView {
  const status = runState(run);
  return {
    id: run.id,
    status,
    trigger: run.trigger,
    count: run.suggestion_count,
    error: status === 'failed' && !run.error ? 'The agent did not finish; try again' : run.error,
    createdAt: run.created_at,
  };
}

function toView(row: AgentSuggestionRow, source: SourceRecord | undefined): SuggestionView {
  return { ...row, sourceChanged: source ? source.hash !== row.source_hash : false };
}

function decision(result: DecisionResult): Response {
  if (result.ok) {
    return json({
      suggestion: result.suggestion,
      ...(result.result ? { result: result.result } : {}),
    });
  }
  return json(
    {
      error: result.error,
      ...(result.detail ? { detail: result.detail } : {}),
      ...(result.suggestion ? { suggestion: result.suggestion } : {}),
    },
    result.status
  );
}

const FORBIDDEN = { error: 'Forbidden' };

/**
 * Whether this person may decide this one suggestion: the deciders always;
 * otherwise only a customer-email suggestion, by whoever holds its page.
 */
async function mayDecide(
  db: NonNullable<ReturnType<typeof getDb>>,
  gate: AdminGate,
  id: string
): Promise<boolean> {
  if (canDecideSuggestions(gate.access)) return true;
  const { data } = await db
    .from('agent_suggestions')
    .select('kind, payload')
    .eq('id', id)
    .maybeSingle();
  const row = data as { kind?: unknown; payload?: unknown } | null;
  return isSuggestionKind(row?.kind) && canDecideSuggestion(gate.access, row.kind, row.payload);
}

function noteOf(value: unknown): string | null {
  return typeof value === 'string' ? value.slice(0, MAX_DECISION_NOTE) : null;
}

/** The people an inventory count credits (the note's author, the last counter), for the name directory. */
function countedByOf(row: AgentSuggestionRow): string[] {
  if (row.kind !== 'inventory.count' && row.kind !== 'inventory.create') return [];
  const payload = row.edited_payload ?? row.payload;
  return [payload.countedBy, payload.lastCountedBy].filter(
    (e): e is string => typeof e === 'string' && e.includes('@')
  );
}

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requireAdminOrPage(cookies, SUGGESTIONS_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const params = url.searchParams;

  if (params.get('count')) return json({ pending: await countPending(db) });

  const context = params.get('context');
  if (context === 'boards') {
    const [boards, columns, fields, owners, dueDays] = await Promise.all([
      db
        .from('boards')
        .select('id, slug, name, card_noun, default_assignee_emails')
        .eq('archived', false)
        .order('sort_order'),
      db
        .from('board_columns')
        .select('board_id, key, label, kind, sort_order')
        .eq('archived', false)
        .order('sort_order'),
      db
        .from('board_fields')
        .select('*')
        .eq('archived', false)
        .neq('kind', 'files')
        .order('sort_order'),
      listAssignable(),
      getSetting('suggestions.dueDays'),
    ]);
    const error = boards.error ?? columns.error ?? fields.error;
    if (error) return dbError(error);
    return json({
      boards: (boards.data ?? []).map((b) => ({
        ...b,
        // Open columns for new work, done ones for work already finished.
        columns: (columns.data ?? []).filter(
          (c) => c.board_id === b.id && (c.kind === 'open' || c.kind === 'done')
        ),
        fields: ((fields.data ?? []) as BoardFieldRow[]).filter((f) => f.board_id === b.id),
      })),
      owners,
      dueDays,
    });
  }
  if (context === 'sop') {
    const id = params.get('id');
    if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);
    const { data, error } = await db
      .from('sops')
      .select('id, slug, title, content_md, current_version')
      .eq('id', id)
      .maybeSingle();
    if (error) return dbError(error);
    if (!data) return json({ error: 'SOP not found' }, 404);
    return json({ sop: data });
  }

  if (context === 'inventory') {
    const { data, error } = await db
      .from('inventory')
      .select(
        'id, name, category, location, in_stock, reorder_at, last_counted_at, last_counted_by, stock_mode'
      )
      .eq('active', true)
      .order('name');
    if (error) return dbError(error);
    return json({
      items: ((data ?? []) as (InventoryOption & { stock_mode?: string })[]).map(
        ({ stock_mode, ...item }): InventoryOption => ({
          ...item,
          in_stock: Number(item.in_stock),
          reorder_at: item.reorder_at == null ? null : Number(item.reorder_at),
          running: stock_mode === 'running',
        })
      ),
    });
  }

  const sourceType = params.get('source');
  if (sourceType) {
    if (!isSuggestionSourceType(sourceType)) return json({ error: 'Unknown source' }, 400);
    const ids = (params.get('ids') ?? '').split(',').filter(isUuid);
    if (ids.length === 0) return json({ suggestions: {}, runs: {}, results: {}, targets: {} });
    if (ids.length > MAX_IDS) return json({ error: `At most ${MAX_IDS} ids` }, 400);

    const [byId, runs, sources] = await Promise.all([
      listForSources(db, sourceType, ids),
      latestRuns(db, sourceType, ids),
      SUGGESTION_SOURCES[sourceType].loadMany(db, ids).catch(() => new Map<string, SourceRecord>()),
    ]);
    const all = [...byId.values()].flat();
    return json({
      suggestions: Object.fromEntries(
        [...byId].map(([id, rows]) => [id, rows.map((row) => toView(row, sources.get(id)))])
      ),
      runs: Object.fromEntries([...runs].map(([id, run]) => [id, toRunView(run)])),
      ...(await resolveLinks(db, all)),
    });
  }

  // The inbox.
  const status = params.get('status') ?? 'pending';
  if (status !== 'pending' && status !== 'decided') {
    return json({ error: 'status must be pending or decided' }, 400);
  }
  const kind = params.get('kind');
  const inboxSource = params.get('sourceType');
  const filter: InboxFilter = {
    status,
    limit: Math.min(Number(params.get('limit')) || INBOX_LIMIT, INBOX_LIMIT),
    ...(isSuggestionKind(kind) ? { kind } : {}),
    ...(isSuggestionSourceType(inboxSource) ? { sourceType: inboxSource } : {}),
  };
  const { rows, error } = await listInbox(db, filter);
  if (error) return json({ error }, 500);

  const sources: Record<string, SourceSummary | null> = {};
  const byType = new Map<string, string[]>();
  for (const row of rows) {
    const list = byType.get(row.source_type) ?? [];
    list.push(row.source_id);
    byType.set(row.source_type, list);
  }
  const loaded = new Map<string, SourceRecord>();
  for (const [type, ids] of byType) {
    if (!isSuggestionSourceType(type)) continue;
    const records = await SUGGESTION_SOURCES[type]
      .loadMany(db, [...new Set(ids)])
      .catch(() => new Map<string, SourceRecord>());
    for (const id of ids) {
      const record = records.get(id);
      if (record) loaded.set(`${type}:${id}`, record);
      sources[`${type}:${id}`] = record
        ? { label: record.label, href: record.href, excerpt: record.text.slice(0, 280) }
        : null;
    }
  }

  return json({
    suggestions: rows.map((row) => toView(row, loaded.get(`${row.source_type}:${row.source_id}`))),
    sources,
    ...(await resolveLinks(db, rows)),
    people: await getPeopleNames(
      rows
        .flatMap((r) => [r.decided_by, r.edited_by, ...countedByOf(r)])
        .filter((e): e is string => !!e)
    ),
    agentsConfigured: suggesterConfigured(),
    suggestionsEnabled: await getSetting('suggestions.enabled'),
  });
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (!isUuid(body.id)) return json({ error: 'id must be a UUID' }, 400);
  if (!(await mayDecide(db, gate, body.id))) return json(FORBIDDEN, 403);
  const by = normalizeEmail(gate.user.email);
  return decision(await editSuggestion(db, body.id, { payload: body.payload, by }));
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415);
  }
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const by = normalizeEmail(gate.user.email);
  if (!by) return json({ error: 'Session has no email' }, 400);

  // One suggestion at a time: its own decider. Everything else: the deciders.
  const single = body.action === 'approve' || body.action === 'dismiss' || body.action === 'rebase';
  if (single) {
    if (!isUuid(body.id)) return json({ error: 'id must be a UUID' }, 400);
    if (!(await mayDecide(db, gate, body.id))) return json(FORBIDDEN, 403);
  } else if (!canDecideSuggestions(gate.access)) {
    return json(FORBIDDEN, 403);
  }

  switch (body.action) {
    case 'approve':
      if (!isUuid(body.id)) return json({ error: 'id must be a UUID' }, 400);
      return decision(
        await approveSuggestion(db, body.id, {
          ...(body.payload !== undefined ? { payload: body.payload } : {}),
          note: noteOf(body.note),
          by,
        })
      );
    case 'approve_many': {
      const raw = Array.isArray(body.items) ? body.items : null;
      if (!raw || raw.length === 0) return json({ error: 'items must list suggestions' }, 400);
      if (raw.length > MAX_BATCH) return json({ error: `At most ${MAX_BATCH} at once` }, 400);
      const items: { id: string; payload?: unknown }[] = [];
      for (const entry of raw) {
        const item = entry as Record<string, unknown> | null;
        if (!item || !isUuid(item.id)) return json({ error: 'each item needs a UUID id' }, 400);
        items.push({
          id: item.id,
          ...(item.payload !== undefined ? { payload: item.payload } : {}),
        });
      }
      if (new Set(items.map((i) => i.id)).size !== items.length) {
        return json({ error: 'each suggestion may appear once' }, 400);
      }
      const decisions = await approveSuggestions(db, items, by, noteOf(body.note));
      return json({
        decisions: decisions.map((d) =>
          d.ok
            ? {
                id: d.id,
                ok: true,
                suggestion: d.suggestion,
                ...(d.result ? { result: d.result } : {}),
              }
            : {
                id: d.id,
                ok: false,
                status: d.status,
                error: d.error,
                ...(d.suggestion ? { suggestion: d.suggestion } : {}),
              }
        ),
      });
    }
    case 'dismiss':
      if (!isUuid(body.id)) return json({ error: 'id must be a UUID' }, 400);
      return decision(await dismissSuggestion(db, body.id, { note: noteOf(body.note), by }));
    case 'rebase':
      if (!isUuid(body.id)) return json({ error: 'id must be a UUID' }, 400);
      return decision(await rebaseSuggestion(db, body.id, by));
    case 'suggest': {
      const { sourceType, sourceId } = body;
      if (!isSuggestionSourceType(sourceType) || !isUuid(sourceId)) {
        return json({ error: 'sourceType and sourceId are required' }, 400);
      }
      // A Pyre Agent conversation files its own suggestions as it goes.
      if (sourceType === 'pyre_agent') {
        return json({ error: 'Ask Pyre Agent in the conversation instead' }, 400);
      }
      if (!suggesterConfigured()) {
        return json(
          { error: 'The agents app is not configured (AGENTS_BASE_URL / EVE_CHANNEL_SECRET)' },
          503
        );
      }
      if (!(await getSetting('suggestions.enabled'))) {
        return json({ error: 'Suggestions are turned off in Settings' }, 409);
      }
      const source = await SUGGESTION_SOURCES[sourceType].load(db, sourceId);
      if (!source) return json({ error: 'Not found' }, 404);
      const filed = await createManualRun(db, source, by);
      if (!filed.ok) return json({ error: filed.error }, 500);
      const { run } = filed;
      const dispatched = await dispatchSuggestion({
        sourceType,
        sourceId,
        trigger: 'manual',
        runId: run.id,
      });
      if (dispatched.via === 'none') return json({ error: dispatched.reason }, 503);
      return json({ run: toRunView(run) }, 202);
    }
    default:
      return json(
        { error: 'action must be approve, approve_many, dismiss, rebase, or suggest' },
        400
      );
  }
};
