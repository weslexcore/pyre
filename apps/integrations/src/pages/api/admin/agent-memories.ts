// What Pyre Agent remembers about the person (lib/pyre-agent/memories), for
// /admin/ask/settings and for the memory proposals the agent makes: Apply
// (and auto-approve, acting as the person) replays them through here, so
// both ways in follow the same checks. Only the caller's own memories, and
// only with the Pyre Agent page.
//
//   GET                          → { memories, limits: { count, length } }
//   POST   { content, source? }  → { memory } 201
//   PATCH  ?id=<uuid> { content, source? } → { memory }
//   DELETE ?id=<uuid>            → { memory } (as it was)
//
// `source` says who wrote it: 'agent' for a proposal that was applied,
// 'person' (the default) for the settings page.

import type { APIRoute } from 'astro';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginDelete, beginMutation, dbError, isUuid, json } from '@/lib/http/route';
import {
  listMemories,
  loadMemory,
  MAX_MEMORIES,
  MAX_MEMORY_LENGTH,
  MEMORIES,
  type MemoryRow,
  memoryView,
  parseMemoryContent,
  parseMemorySource,
} from '@/lib/pyre-agent/memories';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';

export const prerender = false;

const NOT_FOUND = 'Memory not found';

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const email = normalizeEmail(gate.user.email);
  try {
    const rows = await listMemories(db, email);
    return json({
      memories: rows.map(memoryView),
      limits: { count: MAX_MEMORIES, length: MAX_MEMORY_LENGTH },
    });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Could not read memories' }, 500);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  const parsed = parseMemoryContent(body.content);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const existing = await listMemories(db, email);
  const same = existing.find((m) => m.content.toLowerCase() === parsed.content.toLowerCase());
  if (same) return json({ error: 'You already have that memory' }, 409);
  if (existing.length >= MAX_MEMORIES) {
    return json(
      { error: `You have ${MAX_MEMORIES} memories, the most there can be; delete one first` },
      409
    );
  }

  const { data, error } = await db
    .from(MEMORIES)
    .insert({ owner_email: email, content: parsed.content, source: parseMemorySource(body.source) })
    .select('*')
    .single();
  if (error) return dbError(error);
  return json({ memory: memoryView(data as MemoryRow) }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginMutation(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  const id = url.searchParams.get('id') ?? '';
  if (!isUuid(id)) return json({ error: 'id must be a memory id' }, 400);
  const parsed = parseMemoryContent(body.content);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const memory = await loadMemory(db, email, id);
  if (!memory) return json({ error: NOT_FOUND }, 404);
  const { data, error } = await db
    .from(MEMORIES)
    .update({ content: parsed.content, source: parseMemorySource(body.source) })
    .eq('id', memory.id)
    .eq('owner_email', email)
    .select('*')
    .maybeSingle();
  if (error) return dbError(error);
  if (!data) return json({ error: NOT_FOUND }, 404);
  return json({ memory: memoryView(data as MemoryRow) });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email } = ready;
  const id = url.searchParams.get('id') ?? '';
  if (!isUuid(id)) return json({ error: 'id must be a memory id' }, 400);
  const { data, error } = await db
    .from(MEMORIES)
    .delete()
    .eq('id', id)
    .eq('owner_email', email)
    .select('*')
    .maybeSingle();
  if (error) return dbError(error);
  if (!data) return json({ error: NOT_FOUND }, 404);
  return json({ memory: memoryView(data as MemoryRow) });
};
