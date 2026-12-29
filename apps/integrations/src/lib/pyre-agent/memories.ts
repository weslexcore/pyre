// What Pyre Agent remembers about a person (public.pyre_agent_memories):
// short notes, each the person's own, read into the agent's prompt at the
// start of each of their turns (apps/agents agent/lib/knowledge/memories.ts).
//
// Two ways in, one route: the person browses, adds, edits and deletes them on
// /admin/ask/settings, and Pyre Agent proposes new ones, rewrites and
// deletions as actions (memory.create, memory.update, memory.delete) that
// replay through the same route when the person presses Apply — or at once,
// when their auto-approve covers that kind. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { isUuid } from '@/lib/http/json';
import type { ApplyStep } from './types';

export const MEMORIES = 'pyre_agent_memories';
export const MEMORIES_API = '/api/admin/agent-memories';
export const MEMORY_STEPS: ReadonlySet<string> = new Set([
  `POST ${MEMORIES_API}`,
  `PATCH ${MEMORIES_API}`,
  `DELETE ${MEMORIES_API}`,
]);

/** Where the person sees them. */
export const MEMORIES_HREF = '/admin/ask/settings#memories';

/** One memory's link on the settings page. */
export function memoryHref(id: string): string {
  return `/admin/ask/settings#memory-${id}`;
}

/** The column's own limit. */
export const MAX_MEMORY_LENGTH = 500;
/** Per person: every one is in the prompt of every turn, so the list stays short. */
export const MAX_MEMORIES = 100;

export type MemorySource = 'person' | 'agent';

export interface MemoryRow {
  id: string;
  owner_email: string;
  content: string;
  source: MemorySource;
  created_at: string;
  updated_at: string;
}

export interface MemoryView {
  id: string;
  content: string;
  source: MemorySource;
  createdAt: string;
  updatedAt: string;
}

export function memoryView(row: MemoryRow): MemoryView {
  return {
    id: row.id,
    content: row.content,
    source: row.source === 'agent' ? 'agent' : 'person',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A memory's text, checked: one line of words, not blank, not too long. */
export function parseMemoryContent(
  value: unknown
): { ok: true; content: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: 'content must be text' };
  const content = value.replace(/\s+/g, ' ').trim();
  if (!content) return { ok: false, error: 'A memory cannot be empty' };
  if (content.length > MAX_MEMORY_LENGTH) {
    return { ok: false, error: `A memory is at most ${MAX_MEMORY_LENGTH} characters` };
  }
  return { ok: true, content };
}

export function parseMemorySource(value: unknown): MemorySource {
  return value === 'agent' ? 'agent' : 'person';
}

/** Their memories, oldest first. */
export async function listMemories(db: SupabaseClient, email: string): Promise<MemoryRow[]> {
  const { data, error } = await db
    .from(MEMORIES)
    .select('*')
    .eq('owner_email', email)
    .order('created_at', { ascending: true })
    .limit(MAX_MEMORIES);
  if (error) throw new Error(error.message);
  return (data ?? []) as MemoryRow[];
}

/** One of their memories, or null (someone else's reads as none). */
export async function loadMemory(
  db: SupabaseClient,
  email: string,
  id: string
): Promise<MemoryRow | null> {
  if (!isUuid(id)) return null;
  const { data, error } = await db
    .from(MEMORIES)
    .select('*')
    .eq('id', id)
    .eq('owner_email', email)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as MemoryRow | null) ?? null;
}

function sameText(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

type Checked =
  | {
      ok: true;
      proposal: {
        summary: string;
        details: string[];
        steps: ApplyStep[];
        target: { label: string; href: string };
      };
    }
  | { ok: false; error: string };

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
}

/** { content }: a new memory about the asker. */
export async function checkMemoryCreate(
  db: SupabaseClient,
  email: string,
  input: Record<string, unknown>
): Promise<Checked> {
  const parsed = parseMemoryContent(input.content);
  if (!parsed.ok) return parsed;
  const existing = await listMemories(db, email);
  const same = existing.find((m) => sameText(m.content, parsed.content));
  if (same) return fail(`They already have that memory (${same.id}); nothing to add`);
  if (existing.length >= MAX_MEMORIES) {
    return fail(
      `They have ${MAX_MEMORIES} memories, the most there can be; propose rewriting or forgetting one instead`
    );
  }
  return {
    ok: true,
    proposal: {
      summary: clip(`Remember: ${parsed.content}`, 300),
      details: [parsed.content],
      steps: [
        { method: 'POST', path: MEMORIES_API, body: { content: parsed.content, source: 'agent' } },
      ],
      target: { label: clip(parsed.content, 120), href: MEMORIES_HREF },
    },
  };
}

/** { id, content }: one of the asker's memories, rewritten. */
export async function checkMemoryUpdate(
  db: SupabaseClient,
  email: string,
  input: Record<string, unknown>
): Promise<Checked> {
  const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : '';
  const memory = await loadMemory(db, email, id);
  if (!memory) return fail('No memory of theirs has that id; the ids are in your instructions');
  const parsed = parseMemoryContent(input.content);
  if (!parsed.ok) return parsed;
  if (parsed.content === memory.content) return fail('That is what the memory already says');
  return {
    ok: true,
    proposal: {
      summary: clip(`Change a memory to: ${parsed.content}`, 300),
      details: [`Was: ${memory.content}`, `Now: ${parsed.content}`],
      steps: [
        {
          method: 'PATCH',
          path: MEMORIES_API,
          query: { id: memory.id },
          body: { content: parsed.content, source: 'agent' },
        },
      ],
      target: { label: clip(parsed.content, 120), href: memoryHref(memory.id) },
    },
  };
}

/** { id }: one of the asker's memories, forgotten. */
export async function checkMemoryDelete(
  db: SupabaseClient,
  email: string,
  input: Record<string, unknown>
): Promise<Checked> {
  const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : '';
  const memory = await loadMemory(db, email, id);
  if (!memory) return fail('No memory of theirs has that id; the ids are in your instructions');
  return {
    ok: true,
    proposal: {
      summary: clip(`Forget: ${memory.content}`, 300),
      details: [memory.content],
      steps: [{ method: 'DELETE', path: MEMORIES_API, query: { id: memory.id }, body: {} }],
      target: { label: 'Memories', href: MEMORIES_HREF },
    },
  };
}
