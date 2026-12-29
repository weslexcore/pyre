// A person's own Pyre Agent approvals, for /admin/ask/settings: whether the
// changes Pyre Agent proposes apply without waiting for Apply, and the kinds
// of change that always wait anyway (lib/pyre-agent/preferences). The same
// choice decides whether a change made from an artifact's page asks first.
// Only their own row, and only with the Pyre Agent page.
//
//   GET                         → { preferences, kinds, tools }: their choices,
//                                 the kinds of change their pages let the
//                                 agent propose for them, in order, and the
//                                 groups of tools a chat's options menu can
//                                 switch off (lib/pyre-agent/chat-capabilities)
//   PUT { autoApprove, alwaysAsk } → { preferences }

import type { APIRoute } from 'astro';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, json } from '@/lib/http/route';
import { knowledgeScopeFor } from '@/lib/knowledge/scope';
import { CHAT_TOOL_GROUPS, toolGroupsOf } from '@/lib/pyre-agent/chat-capabilities';
import { proposableKinds } from '@/lib/pyre-agent/kinds';
import { loadPreferences, parsePreferences, savePreferences } from '@/lib/pyre-agent/preferences';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const email = normalizeEmail(gate.user.email);
  const { access } = gate;
  const kinds = proposableKinds(access);
  // The groups of tools a chat's options menu may switch off: those they hold.
  const held = toolGroupsOf(await knowledgeScopeFor(gate));
  const tools = held.filter((group) => CHAT_TOOL_GROUPS.includes(group));
  return json({ preferences: await loadPreferences(db, email), kinds, tools });
};

export const PUT: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  const parsed = parsePreferences(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const saved = await savePreferences(db, email, parsed.prefs);
  if (!saved.ok) return json({ error: saved.error }, 500);
  return json({ preferences: saved.prefs });
};
