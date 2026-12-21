// A person's Pyre Agent approvals (public.pyre_agent_preferences): whether
// the changes the agent proposes apply at once, and the kinds that always
// wait for Apply. Read by the agent's propose call (/api/agent/pyre), by an
// artifact's change (/api/admin/agent-artifacts), and edited on
// /admin/ask/settings (/api/admin/agent-preferences). Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ACTION_KINDS,
  type ActionKind,
  type AgentPreferences,
  DEFAULT_AGENT_PREFERENCES,
  isActionKind,
} from './types';

export const PREFERENCES = 'pyre_agent_preferences';

interface PreferencesRow {
  email: string;
  auto_approve: boolean;
  always_ask: string[] | null;
}

export function preferencesOf(row: PreferencesRow | null): AgentPreferences {
  if (!row)
    return { ...DEFAULT_AGENT_PREFERENCES, alwaysAsk: [...DEFAULT_AGENT_PREFERENCES.alwaysAsk] };
  return {
    autoApprove: row.auto_approve === true,
    alwaysAsk: (row.always_ask ?? []).filter(isActionKind),
  };
}

/**
 * The person's choices. A failed read (or a database before the migration)
 * reads as the defaults, which never apply anything without asking.
 */
export async function loadPreferences(
  db: SupabaseClient,
  email: string
): Promise<AgentPreferences> {
  const { data, error } = await db
    .from(PREFERENCES)
    .select('email, auto_approve, always_ask')
    .eq('email', email)
    .maybeSingle();
  if (error) {
    console.error('[pyre-agent] preferences read failed:', error.message);
    return preferencesOf(null);
  }
  return preferencesOf(data as PreferencesRow | null);
}

/** The settings page's change, checked: a boolean and a list of known kinds. */
export function parsePreferences(
  body: Record<string, unknown>
): { ok: true; prefs: AgentPreferences } | { ok: false; error: string } {
  if (typeof body.autoApprove !== 'boolean')
    return { ok: false, error: 'autoApprove must be true or false' };
  if (!Array.isArray(body.alwaysAsk) || !body.alwaysAsk.every(isActionKind)) {
    return { ok: false, error: `alwaysAsk must be a list of ${ACTION_KINDS.join(', ')}` };
  }
  const alwaysAsk = ACTION_KINDS.filter((kind) => (body.alwaysAsk as ActionKind[]).includes(kind));
  return { ok: true, prefs: { autoApprove: body.autoApprove, alwaysAsk } };
}

export async function savePreferences(
  db: SupabaseClient,
  email: string,
  prefs: AgentPreferences
): Promise<{ ok: true; prefs: AgentPreferences } | { ok: false; error: string }> {
  const { data, error } = await db
    .from(PREFERENCES)
    .upsert(
      { email, auto_approve: prefs.autoApprove, always_ask: prefs.alwaysAsk },
      { onConflict: 'email' }
    )
    .select('email, auto_approve, always_ask')
    .single();
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not save' };
  return { ok: true, prefs: preferencesOf(data as PreferencesRow) };
}
