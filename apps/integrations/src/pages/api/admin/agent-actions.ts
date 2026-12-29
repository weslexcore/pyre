// The board and inventory changes Pyre Agent proposed in a conversation, for
// the person in it: read them back to draw the cards in the chat, and apply
// or dismiss each one. Only the asker's own rows, and only with the agent
// page grant (/admin/ask).
//
// Applying replays the stored request through the routes themselves
// (board-cards, board-events, boards, board-sections and board-order for the
// sections on the boards index, goal-kpis, inventory, inventory orders
// and their deliveries, schedule-proposals for a schedule draft review,
// opening-hours for the core hours, slots and one-off days, and shifts for
// new shifts; shift-assignments for who is on a live shift; shift-requests,
// hours-change-requests, shift-sub and shift-swap for decisions on requests;
// schedule-time-off and staff-preferences for availability; agent-memories
// for what the agent remembers about the person; sync-shifts
// re-plans after a partly applied opening hours change), handed this
// request's own cookies — so the change is made by the person, under their
// grants, with every rule, trail entry, and notification the page would give
// a click. A refused or failed change puts the row back to pending with the
// route's error, so the card can say why and be tried again.
//
//   GET  ?sessionId=…&about=id,id    → { actions, suggestions } — every session
//                                     of the conversation that session is in.
//                                     `suggestions` are the SOP and message
//                                     suggestions it filed (lib/pyre-agent/
//                                     suggestions): { items, results, targets,
//                                     people, canDecide, decidableKinds }
//                                     (the email kinds their pages let them
//                                     decide too). They are decided
//                                     through /api/admin/suggestions, like a
//                                     shift note's, by whoever may. `about`
//                                     adds suggestions from anywhere in the
//                                     queue that the chat is about or revised
//                                     (only those the caller decides); with it
//                                     sessionId may be left out, for a chat
//                                     that has not sent its first message.
//   POST { id, action: 'apply' }   → { action }   (409 when it is no longer pending)
//   POST { id, action: 'dismiss' } → { action }

import type { SupabaseClient } from '@supabase/supabase-js';
import type { APIContext, APIRoute } from 'astro';
import { assertSameOrigin, requirePage } from '@/lib/auth/admin';
import { type AgentSuggestionRow, getDb, type PyreAgentActionRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { dbError, json } from '@/lib/http/route';
import { conversationOf, sessionsOf } from '@/lib/knowledge/conversation';
import { actionView, replayAction, type StepResponse } from '@/lib/pyre-agent/actions';
import { STARTER_API } from '@/lib/pyre-agent/email-templates';
import { SHIFT_SYNC_API } from '@/lib/pyre-agent/opening-hours';
import {
  canDecideSuggestion,
  canDecideSuggestions,
  decidableKinds,
} from '@/lib/pyre-agent/suggestions';
import { type ActionView, type ApplyStep, PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import { getPeopleNames } from '@/lib/sops/people';
import { resolveLinks } from '@/lib/suggestions/store';
import { currentPayload, isUuid, type SuggestionView } from '@/lib/suggestions/types';
import * as agentMemories from './agent-memories';
import * as boardCards from './board-cards';
import * as boardEvents from './board-events';
import * as boardOrder from './board-order';
import * as boardSections from './board-sections';
import * as boards from './boards';
import * as emailStarters from './email-starters';
import * as emailStarter from './email-starters/[id]';
import * as emailTemplateOrder from './email-template-order';
import * as emailTemplateSections from './email-template-sections';
import * as emailTemplates from './email-templates';
import * as goalKpis from './goal-kpis';
import * as hoursChangeRequests from './hours-change-requests';
import * as inventory from './inventory';
import * as inventoryOrderReceipts from './inventory-order-receipts';
import * as inventoryOrders from './inventory-orders';
import * as journeyOrder from './journey-order';
import * as journeySections from './journey-sections';
import * as newsletterOrder from './newsletter-order';
import * as newsletterSections from './newsletter-sections';
import * as openingHours from './opening-hours';
import * as scheduleProposals from './schedule-proposals';
import * as scheduleTimeOff from './schedule-time-off';
import * as shiftAssignments from './shift-assignments';
import * as shiftRequests from './shift-requests';
import * as shiftSub from './shift-sub';
import * as shiftSwap from './shift-swap';
import * as shifts from './shifts';
import * as staffPreferences from './staff-preferences';
import * as subscribers from './subscribers';
import * as subscriberPerson from './subscribers/person';
import * as segmentPeople from './subscribers/segment-people';
import * as segments from './subscribers/segments';
import * as subscriberTags from './subscribers/tags';
import * as unsubscribe from './subscribers/unsubscribe';
import * as syncShifts from './sync-shifts';

export const prerender = false;

/** Every route a proposal can be replayed through; see ALLOWED_STEPS. */
export const ROUTES: Record<string, Partial<Record<ApplyStep['method'], APIRoute>>> = {
  '/api/admin/board-cards': { POST: boardCards.POST, PATCH: boardCards.PATCH },
  '/api/admin/board-events': { POST: boardEvents.POST },
  '/api/admin/boards': { POST: boards.POST },
  '/api/admin/goal-kpis': { PATCH: goalKpis.PATCH },
  '/api/admin/board-sections': { POST: boardSections.POST, PATCH: boardSections.PATCH },
  '/api/admin/board-order': { PUT: boardOrder.PUT },
  '/api/admin/inventory': { POST: inventory.POST, PATCH: inventory.PATCH },
  '/api/admin/inventory-orders': { POST: inventoryOrders.POST, PATCH: inventoryOrders.PATCH },
  '/api/admin/inventory-order-receipts': { POST: inventoryOrderReceipts.POST },
  '/api/admin/schedule-proposals': { POST: scheduleProposals.POST },
  '/api/admin/opening-hours': { POST: openingHours.POST },
  '/api/admin/shifts': { POST: shifts.POST },
  '/api/admin/shift-assignments': {
    POST: shiftAssignments.POST,
    PATCH: shiftAssignments.PATCH,
    DELETE: shiftAssignments.DELETE,
  },
  '/api/admin/shift-requests': { PATCH: shiftRequests.PATCH, DELETE: shiftRequests.DELETE },
  '/api/admin/hours-change-requests': {
    PATCH: hoursChangeRequests.PATCH,
    DELETE: hoursChangeRequests.DELETE,
  },
  '/api/admin/shift-sub': { PATCH: shiftSub.PATCH, DELETE: shiftSub.DELETE },
  '/api/admin/shift-swap': { PATCH: shiftSwap.PATCH },
  '/api/admin/schedule-time-off': {
    POST: scheduleTimeOff.POST,
    PATCH: scheduleTimeOff.PATCH,
    DELETE: scheduleTimeOff.DELETE,
  },
  '/api/admin/staff-preferences': { PATCH: staffPreferences.PATCH },
  '/api/admin/agent-memories': {
    POST: agentMemories.POST,
    PATCH: agentMemories.PATCH,
    DELETE: agentMemories.DELETE,
  },
  '/api/admin/newsletter-sections': {
    POST: newsletterSections.POST,
    PATCH: newsletterSections.PATCH,
    DELETE: newsletterSections.DELETE,
  },
  '/api/admin/newsletter-order': { PUT: newsletterOrder.PUT },
  '/api/admin/journey-sections': {
    POST: journeySections.POST,
    PATCH: journeySections.PATCH,
    DELETE: journeySections.DELETE,
  },
  '/api/admin/journey-order': { PUT: journeyOrder.PUT },
  '/api/admin/email-template-sections': {
    POST: emailTemplateSections.POST,
    PATCH: emailTemplateSections.PATCH,
    DELETE: emailTemplateSections.DELETE,
  },
  '/api/admin/email-template-order': { PUT: emailTemplateOrder.PUT },
  '/api/admin/email-templates': { PATCH: emailTemplates.PATCH },
  '/api/admin/email-starters': { POST: emailStarters.POST },
  // Its own route takes the id from the path; a stored call has it in the query.
  [STARTER_API]: {
    PATCH: (context) =>
      emailStarter.PATCH({
        ...context,
        params: { id: context.url.searchParams.get('id') ?? undefined },
      } as APIContext),
  },
  '/api/admin/subscribers': { POST: subscribers.POST },
  '/api/admin/subscribers/person': { PATCH: subscriberPerson.PATCH },
  '/api/admin/subscribers/tags': { PATCH: subscriberTags.PATCH },
  '/api/admin/subscribers/unsubscribe': { POST: unsubscribe.POST },
  '/api/admin/subscribers/segments': {
    POST: segments.POST,
    PATCH: segments.PATCH,
    DELETE: segments.DELETE,
  },
  '/api/admin/subscribers/segment-people': { PATCH: segmentPeople.PATCH },
  // Not a step a proposal can hold: run after a partly applied opening hours change.
  [SHIFT_SYNC_API]: { POST: syncShifts.POST },
};

/** Per conversation; a long planning chat proposes a few dozen at most. */
const MAX_ACTIONS = 200;

/** Past the function budget, an 'applying' row is a crashed apply, not a running one. */
const CLAIM_LAPSE_MS = 2 * 60 * 1000;

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
  // Suggestions the chat is about ("Chat about this" on a card) or that the
  // agent revised in it: drawn in the chat like the ones it filed, for
  // whoever decides them. A conversation not yet started has only these.
  const aboutIds = [
    ...new Set((url.searchParams.get('about') ?? '').split(',').filter(isUuid)),
  ].slice(0, MAX_ACTIONS);
  if (!sessionId && aboutIds.length === 0) return json({ error: 'sessionId is required' }, 400);

  const email = normalizeEmail(gate.user.email);
  const conversationId = sessionId ? await conversationOf(db, email, sessionId) : '';
  const sessions = sessionId ? await sessionsOf(db, email, conversationId) : [];
  let data: unknown[] | null = [];
  if (sessions.length > 0) {
    const found = await db
      .from('pyre_agent_actions')
      .select('*')
      .in('session_id', sessions)
      .eq('asked_by', email)
      .order('created_at', { ascending: true })
      .limit(MAX_ACTIONS);
    if (found.error) return dbError(found.error);
    data = found.data;
  }

  // The conversation's suggestions: only runs this person filed, so another
  // person's conversation id reads as empty.
  const { data: runs, error: runError } = conversationId
    ? await db
        .from('agent_suggestion_runs')
        .select('id')
        .eq('source_type', 'pyre_agent')
        .eq('source_id', conversationId)
        .eq('requested_by', email)
        .limit(MAX_ACTIONS)
    : { data: [], error: null };
  // A failed read (e.g. before the pyre_agent_suggestions migration, when
  // source_id is still a uuid) must not take the proposals down with it.
  if (runError) console.error('[agent-actions] suggestion runs read failed:', runError.message);
  const runIds = runError ? [] : ((runs ?? []) as { id: string }[]).map((r) => r.id);
  let rows: AgentSuggestionRow[] = [];
  if (runIds.length > 0) {
    const { data: found, error: suggestionError } = await db
      .from('agent_suggestions')
      .select('*')
      .in('run_id', runIds)
      .neq('status', 'superseded')
      .order('created_at', { ascending: true });
    if (suggestionError) {
      console.error('[agent-actions] suggestions read failed:', suggestionError.message);
    } else {
      rows = (found ?? []) as AgentSuggestionRow[];
    }
  }
  // The ones it is about come from anywhere in the queue, so only those this
  // person decides are shown; another person's id reads as nothing.
  const wanted = aboutIds.filter((id) => !rows.some((r) => r.id === id));
  if (wanted.length > 0) {
    const { data: found, error: aboutError } = await db
      .from('agent_suggestions')
      .select('*')
      .in('id', wanted)
      .neq('status', 'superseded')
      .order('created_at', { ascending: true });
    if (aboutError) {
      console.error('[agent-actions] about suggestions read failed:', aboutError.message);
    } else {
      rows = [
        ...rows,
        ...((found ?? []) as AgentSuggestionRow[]).filter((row) =>
          canDecideSuggestion(gate.access, row.kind, currentPayload(row))
        ),
      ];
    }
  }
  const links = await resolveLinks(db, rows);
  const people = await getPeopleNames(
    rows.flatMap((r) => [r.decided_by, r.edited_by]).filter((e): e is string => !!e)
  );
  const items: SuggestionView[] = rows.map((row) => ({ ...row, sourceChanged: false }));

  return json({
    actions: ((data ?? []) as PyreAgentActionRow[]).map(actionView),
    suggestions: {
      items,
      results: links.results,
      targets: links.targets,
      people,
      canDecide: canDecideSuggestions(gate.access),
      decidableKinds: decidableKinds(gate.access),
    },
  });
};

/**
 * One stored call, run through its route as the person making this request
 * (their own cookies), or — with `forwardHeaders` false — as whoever an
 * enclosing actAs names (lib/auth/act-as: Pyre Agent applying a change on its
 * own for someone with auto-approve on), with nothing of the request it came
 * in on passed along.
 */
export function runAsCaller(context: APIContext, forwardHeaders = true) {
  return async (step: ApplyStep): Promise<StepResponse> => {
    const handler = ROUTES[step.path]?.[step.method];
    if (!handler) return { status: 400, body: { error: 'Not a change Pyre Agent can apply' } };
    const target = new URL(step.path, context.url);
    for (const [key, value] of Object.entries(step.query ?? {})) {
      target.searchParams.set(key, value);
    }
    const headers = new Headers({ 'content-type': 'application/json' });
    if (forwardHeaders) {
      for (const name of ['cookie', 'origin', 'referer', 'host']) {
        const value = context.request.headers.get(name);
        if (value) headers.set(name, value);
      }
    }
    const response = await handler({
      ...context,
      url: target,
      request: new Request(target, {
        method: step.method,
        headers,
        body: JSON.stringify(step.body),
      }),
    } as APIContext);
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      // A route that answered without JSON: the status says enough.
    }
    return { status: response.status, body };
  };
}

export const POST: APIRoute = async (context) => {
  const { cookies, request } = context;
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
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
  const id = typeof body.id === 'string' ? body.id : '';
  const email = normalizeEmail(gate.user.email);

  const { data: found, error: readError } = await db
    .from('pyre_agent_actions')
    .select('*')
    .eq('id', id)
    .eq('asked_by', email)
    .maybeSingle();
  if (readError) return dbError(readError);
  const row = found as PyreAgentActionRow | null;
  if (!row) return json({ error: 'Proposal not found' }, 404);

  if (body.action === 'dismiss') {
    const { data, error } = await db
      .from('pyre_agent_actions')
      .update({ status: 'dismissed', decided_at: new Date().toISOString(), error: null })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (error) return dbError(error);
    if (!data) return json({ error: 'That proposal was already decided' }, 409);
    return json({ action: actionView(data as PyreAgentActionRow) });
  }

  if (body.action !== 'apply') return json({ error: "action must be 'apply' or 'dismiss'" }, 400);

  const applied = await applyAction(db, row.id, runAsCaller(context));
  if ('dbError' in applied) return dbError(applied.dbError);
  if (applied.conflict) return json({ error: 'That proposal was already decided' }, 409);
  return json({ action: applied.action }, applied.ok ? 200 : 422);
};

/**
 * Claim a pending proposal, replay it through `run`, and close it: applied
 * with a link to what it made, or back to pending with the route's error.
 * Pressing Apply and auto-approve (/api/agent/pyre) both come through here.
 */
export async function applyAction(
  db: SupabaseClient,
  id: string,
  run: (step: ApplyStep) => Promise<StepResponse>,
  options: { auto?: boolean } = {}
): Promise<
  | { ok: boolean; conflict?: false; action: ActionView }
  | { ok: false; conflict: true }
  | { dbError: { message: string } }
> {
  // Claim it, so a double click or a second tab cannot apply it twice. A
  // claim left behind by a function that died mid-apply lapses after a while.
  const stale = new Date(Date.now() - CLAIM_LAPSE_MS).toISOString();
  const { data: claimed, error: claimError } = await db
    .from('pyre_agent_actions')
    .update({ status: 'applying', error: null })
    .eq('id', id)
    .or(`status.eq.pending,and(status.eq.applying,updated_at.lt.${stale})`)
    .select('*')
    .maybeSingle();
  if (claimError) return { dbError: claimError };
  if (!claimed) return { ok: false, conflict: true };

  let outcome: Awaited<ReturnType<typeof replayAction>>;
  try {
    outcome = await replayAction(db, claimed as PyreAgentActionRow, run);
  } catch (error) {
    outcome = { ok: false, error: error instanceof Error ? error.message : 'The change failed' };
  }

  const update = outcome.ok
    ? {
        status: 'applied',
        decided_at: new Date().toISOString(),
        result_label: outcome.label.slice(0, 300),
        result_href: outcome.href,
        error: outcome.warning,
        ...(options.auto ? { auto_applied: true } : {}),
      }
    : { status: 'pending', error: outcome.error.slice(0, 1000) };
  const { data, error } = await db
    .from('pyre_agent_actions')
    .update(update)
    .eq('id', id)
    .select('*')
    .single();
  if (error) return { dbError: error };
  return { ok: outcome.ok, action: actionView(data as PyreAgentActionRow) };
}
