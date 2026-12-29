// pyre-agents reports here when the turn an email to Pyre Agent's address
// started has ended, so the run is closed and the agent's answer is emailed
// back to the person who wrote in (lib/pyre-agent/inbound-email). The run id
// rode into the session in a header when it started and comes back from the
// session's auth on the agent side, not from the model.
//
//   POST { runId, sessionId?, turnId?, error? } → { ok, closed }
//     closed is false when the run was already settled (a repeat report, or
//     the tick's sweep got there first).
//
// Auth: Bearer AGENT_API_SECRET (server-to-server; never cookies).

import type { APIRoute } from 'astro';
import { agentUnauthorizedResponse, isAgentAuthorized } from '@/lib/agent/auth';
import { getDb } from '@/lib/db';
import { isUuid } from '@/lib/http/json';
import { json } from '@/lib/http/route';
import { finishEmailRun, INBOUND_TABLE } from '@/lib/pyre-agent/inbound-email';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!isAgentAuthorized(request)) return agentUnauthorizedResponse();
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (!isUuid(body.runId)) return json({ error: 'runId must name an email run' }, 400);

  // The run must be the one this session was opened for.
  if (typeof body.sessionId === 'string') {
    const { data } = await db
      .from(INBOUND_TABLE)
      .select('session_id')
      .eq('id', body.runId)
      .maybeSingle();
    const sessionId = (data as { session_id: string | null } | null)?.session_id;
    if (sessionId && sessionId !== body.sessionId) {
      return json({ error: 'That email run belongs to another session' }, 409);
    }
  }

  const error = typeof body.error === 'string' && body.error.trim() ? body.error.trim() : null;
  const closed = await finishEmailRun(
    db,
    body.runId,
    error ? { ok: false, error: `The agent stopped: ${error}` } : { ok: true },
    typeof body.sessionId === 'string' ? body.sessionId.slice(0, 200) : null,
    typeof body.turnId === 'string' && body.turnId.trim() ? body.turnId.trim().slice(0, 200) : null
  );
  return json({ ok: true, closed });
};
