// Saved prompts in the Pyre Agent chat (lib/pyre-agent/saved-prompts.ts): a
// request kept under a command name, run again by typing /name in the
// composer and offered at the top of a new conversation.
//
//   GET                       → { prompts } — the caller's, most recently and often used first
//   POST   { command, prompt } → { prompt } — saved; 409 when the name is taken
//   PATCH  { id }             → { prompt } — counted as used just now
//   DELETE ?id=…              → { deleted }
//
// Every read and write is scoped to the caller's session email. Same gate
// as the ask route: the Ask page grant.

import type { APIRoute } from 'astro';
import {
  beginDelete,
  beginMutation,
  beginRead,
  dbError,
  isUniqueViolation,
  isUuid,
  json,
  sessionEmail,
} from '@/lib/http/route';
import { MAX_QUESTION_LENGTH, sanitizeQuestion } from '@/lib/knowledge/scope';
import {
  MAX_SAVED_PROMPTS,
  normalizeCommand,
  rankPrompts,
  type SavedPrompt,
} from '@/lib/pyre-agent/saved-prompts';

export const prerender = false;

const PAGE = '/admin/ask';
const TABLE = 'pyre_agent_saved_prompts';
const COLUMNS = 'id, command, prompt, use_count, last_used_at, created_at';

interface Row {
  id: string;
  command: string;
  prompt: string;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
}

function view(row: Row): SavedPrompt {
  return {
    id: row.id,
    command: row.command,
    prompt: row.prompt,
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };
}

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const { data, error } = await ready.db
    .from(TABLE)
    .select(COLUMNS)
    .eq('owner_email', sessionEmail(ready.gate))
    .limit(MAX_SAVED_PROMPTS * 2);
  if (error) return dbError(error);
  return json({ prompts: rankPrompts(((data ?? []) as Row[]).map(view)) });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;

  const command = typeof body.command === 'string' ? normalizeCommand(body.command) : null;
  if (!command) {
    return json(
      { error: 'A command name is letters, numbers and hyphens, 32 characters at most' },
      400
    );
  }
  const prompt =
    typeof body.prompt === 'string' && body.prompt.length <= MAX_QUESTION_LENGTH * 2
      ? sanitizeQuestion(body.prompt)
      : '';
  if (!prompt) {
    return json({ error: `prompt is required (${MAX_QUESTION_LENGTH} characters at most)` }, 400);
  }

  const { count, error: countError } = await db
    .from(TABLE)
    .select('id', { count: 'exact', head: true })
    .eq('owner_email', email);
  if (countError) return dbError(countError);
  if ((count ?? 0) >= MAX_SAVED_PROMPTS) {
    return json({ error: `At most ${MAX_SAVED_PROMPTS} prompts can be saved` }, 409);
  }

  const { data, error } = await db
    .from(TABLE)
    .insert({ owner_email: email, command, prompt })
    .select(COLUMNS)
    .single();
  if (error) {
    if (isUniqueViolation(error)) return json({ error: `You already have /${command}` }, 409);
    return dbError(error);
  }
  return json({ prompt: view(data as Row) }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  if (typeof body.id !== 'string' || !isUuid(body.id)) {
    return json({ error: 'id is required' }, 400);
  }

  const { data: current, error: readError } = await db
    .from(TABLE)
    .select('use_count')
    .eq('id', body.id)
    .eq('owner_email', email)
    .maybeSingle();
  if (readError) return dbError(readError);
  if (!current) return json({ error: 'That prompt is no longer saved' }, 404);

  // Two tabs running it in the same instant can count once; it only ranks a menu.
  const { data, error } = await db
    .from(TABLE)
    .update({
      use_count: (current as { use_count: number }).use_count + 1,
      last_used_at: new Date().toISOString(),
    })
    .eq('id', body.id)
    .eq('owner_email', email)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return dbError(error);
  if (!data) return json({ error: 'That prompt is no longer saved' }, 404);
  return json({ prompt: view(data as Row) });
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
