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
import { canViewPage, hasScheduleManage } from '@/components/admin/adminTools';
import { requirePage } from '@/lib/auth/admin';
import { canViewBoardsTool } from '@/lib/boards/access';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, json } from '@/lib/http/route';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { knowledgeScopeFor } from '@/lib/knowledge/scope';
import { toolGroupsOf } from '@/lib/pyre-agent/chat-capabilities';
import { loadPreferences, parsePreferences, savePreferences } from '@/lib/pyre-agent/preferences';
import {
  type ActionKind,
  BOARD_ACTION_KINDS,
  INVENTORY_ACTION_KINDS,
  JOURNEY_ACTION_KINDS,
  MEMORY_ACTION_KINDS,
  NEWSLETTER_ACTION_KINDS,
  PYRE_AGENT_HREF,
  SCHEDULE_ACTION_KINDS,
  SCHEDULE_SELF_ACTION_KINDS,
  SUBSCRIBER_ACTION_KINDS,
  TEMPLATE_ACTION_KINDS,
} from '@/lib/pyre-agent/types';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const email = normalizeEmail(gate.user.email);
  const { access } = gate;
  const kinds: ActionKind[] = [
    ...(canViewBoardsTool(access) ? BOARD_ACTION_KINDS : []),
    ...(canViewPage(access, INVENTORY_HREF) ? INVENTORY_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/schedule') ? SCHEDULE_SELF_ACTION_KINDS : []),
    ...(hasScheduleManage(access) ? SCHEDULE_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/newsletters') ? NEWSLETTER_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/journeys') ? JOURNEY_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/email-templates') ? TEMPLATE_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/subscribers') ? SUBSCRIBER_ACTION_KINDS : []),
    ...MEMORY_ACTION_KINDS,
  ];
  // The groups of tools a chat's options menu may switch off: those they hold.
  const tools = toolGroupsOf(await knowledgeScopeFor(gate));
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
