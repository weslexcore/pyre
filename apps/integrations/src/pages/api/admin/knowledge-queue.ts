// The Pyre Agent chat's queue (lib/pyre-agent/queue.ts): messages a person
// typed while the agent was still answering, waiting to be sent one at a
// time, in order, each as its own turn. Stored per conversation so they
// survive leaving the page, closing the dock, and a second tab.
//
//   GET    ?conversationId=…              → { items: [{ id, text }] } in send order
//   POST   { conversationId, text, front? } → { item } — queued last, or first
//                                           when a "Send now" missed its turn
//   PATCH  { id, text }                   → { item } — edited before it is sent
//   DELETE ?id=…                          → { deleted } — removed, or claimed
//                                           for sending: only the request that
//                                           deletes the row sends it, so two
//                                           tabs never send the same message
//
// Every read and write is scoped to the caller's session email, so a
// conversation id that is not theirs only ever reaches their own (empty)
// queue. Same gate as the ask route: the Ask page grant.

import type { APIRoute } from 'astro';
import {
  beginDelete,
  beginMutation,
  beginRead,
  dbError,
  isUuid,
  json,
  sessionEmail,
} from '@/lib/http/route';
import { MAX_QUESTION_LENGTH, sanitizeQuestion } from '@/lib/knowledge/scope';
import { MAX_QUEUED, positionFor, type QueuedRow, sortQueue } from '@/lib/pyre-agent/queue';

export const prerender = false;

const PAGE = '/admin/ask';
const TABLE = 'pyre_agent_queued_messages';

function conversationIdOf(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() && raw.trim().length <= 200 ? raw.trim() : null;
}

function textOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_QUESTION_LENGTH * 2) return null;
  return sanitizeQuestion(raw) || null;
}

export const GET: APIRoute = async ({ cookies, request }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const email = sessionEmail(ready.gate);
  const conversationId = conversationIdOf(new URL(request.url).searchParams.get('conversationId'));
  if (!conversationId) return json({ error: 'conversationId is required' }, 400);

  const { data, error } = await ready.db
    .from(TABLE)
    .select('id, text, position, created_at')
    .eq('owner_email', email)
    .eq('conversation_id', conversationId)
    .limit(MAX_QUEUED * 2);
  if (error) return dbError(error);
  return json({ items: sortQueue((data ?? []) as QueuedRow[]) });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  const conversationId = conversationIdOf(body.conversationId);
  if (!conversationId) return json({ error: 'conversationId is required' }, 400);
  const text = textOf(body.text);
  if (!text)
    return json({ error: `text is required (${MAX_QUESTION_LENGTH} characters at most)` }, 400);

  const { data: existing, error: readError } = await db
    .from(TABLE)
    .select('position')
    .eq('owner_email', email)
    .eq('conversation_id', conversationId);
  if (readError) return dbError(readError);
  const positions = ((existing ?? []) as { position: number }[]).map((row) => row.position);
  if (positions.length >= MAX_QUEUED) {
    return json({ error: `At most ${MAX_QUEUED} messages can wait at once` }, 409);
  }

  const { data, error } = await db
    .from(TABLE)
    .insert({
      conversation_id: conversationId,
      owner_email: email,
      position: positionFor(positions, body.front === true),
      text,
    })
    .select('id, text')
    .single();
  if (error) return dbError(error);
  return json({ item: data }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  if (typeof body.id !== 'string' || !isUuid(body.id))
    return json({ error: 'id is required' }, 400);
  const text = textOf(body.text);
  if (!text)
    return json({ error: `text is required (${MAX_QUESTION_LENGTH} characters at most)` }, 400);

  const { data, error } = await db
    .from(TABLE)
    .update({ text })
    .eq('id', body.id)
    .eq('owner_email', email)
    .select('id, text')
    .maybeSingle();
  if (error) return dbError(error);
  // Already sent (or removed in another tab).
  if (!data) return json({ error: 'That message is no longer waiting' }, 404);
  return json({ item: data });
};

export const DELETE: APIRoute = async ({ cookies, request }) => {
  const ready = await beginDelete(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!isUuid(id)) return json({ error: 'id is required' }, 400);

  const { data, error } = await ready.db
    .from(TABLE)
    .delete()
    .eq('id', id)
    .eq('owner_email', ready.email)
    .select('id');
  if (error) return dbError(error);
  return json({ deleted: (data ?? []).length > 0 });
};
