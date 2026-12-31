// What /admin/ask/apps shows: a person's connected apps, the changes those
// apps proposed that still wait for them, and the log of every call. Admins
// can look at everyone's. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { PyreAgentActionRow } from '@/lib/db';
import { actionView } from '@/lib/pyre-agent/actions';
import type { ActionView } from '@/lib/pyre-agent/types';
import type { ConnectedAppRow } from './store';
import { CONNECTED_TOOLS } from './tools';

export interface ConnectedAppView {
  id: string;
  name: string;
  ownerEmail: string;
  connectedAt: string;
  lastUsedAt: string | null;
}

/** One recorded call, and what became of the change it proposed. */
export interface CallView {
  id: string;
  appName: string;
  ownerEmail: string;
  tool: string;
  /** The tool's name in words. */
  title: string;
  input: Record<string, unknown>;
  outcome: 'started' | 'ok' | 'failed';
  error: string | null;
  at: string;
  action: (ActionView & { decidedAt: string | null }) | null;
}

export interface Activity {
  apps: ConnectedAppView[];
  waiting: (ActionView & { appName: string })[];
  calls: CallView[];
  /** There are older calls than these. */
  more: boolean;
}

const PAGE = 50;
const MAX_WAITING = 50;

/** A tool since removed keeps its own name in the log. */
const titleOf = (tool: string): string =>
  CONNECTED_TOOLS.find((known) => known.name === tool)?.title ?? tool;

/** `ownerEmail` null: everyone's. `before`: only calls older than this instant. */
export async function loadActivity(
  db: SupabaseClient,
  ownerEmail: string | null,
  viewerEmail: string,
  before: string | null
): Promise<Activity> {
  let apps = db
    .from('connected_apps')
    .select('*')
    .is('revoked_at', null)
    .order('created_at', { ascending: false });
  let calls = db
    .from('connected_app_calls')
    .select('*, connected_apps(name), pyre_agent_actions(*)')
    .order('created_at', { ascending: false })
    .limit(PAGE + 1);
  if (ownerEmail !== null) {
    apps = apps.eq('owner_email', ownerEmail);
    calls = calls.eq('owner_email', ownerEmail);
  }
  if (before) calls = calls.lt('created_at', before);

  const [appRows, callRows, waitingRows] = await Promise.all([
    apps,
    calls,
    // Only ever the viewer's own: nobody else can apply theirs.
    db
      .from('pyre_agent_actions')
      .select('*, connected_apps(name)')
      .eq('asked_by', viewerEmail)
      .not('connected_app_id', 'is', null)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(MAX_WAITING),
  ]);
  for (const { error } of [appRows, callRows, waitingRows]) {
    if (error) throw new Error(error.message);
  }

  type Named = { connected_apps: { name: string } };
  type CallRow = Named & {
    id: string;
    owner_email: string;
    tool: string;
    input: Record<string, unknown>;
    outcome: CallView['outcome'];
    error: string | null;
    created_at: string;
    pyre_agent_actions: PyreAgentActionRow | null;
  };
  const rows = (callRows.data ?? []) as unknown as CallRow[];
  return {
    apps: ((appRows.data ?? []) as ConnectedAppRow[]).map((app) => ({
      id: app.id,
      name: app.name,
      ownerEmail: app.owner_email,
      connectedAt: app.created_at,
      lastUsedAt: app.last_used_at,
    })),
    waiting: ((waitingRows.data ?? []) as unknown as (PyreAgentActionRow & Named)[]).map((row) => ({
      ...actionView(row),
      appName: row.connected_apps.name,
    })),
    calls: rows.slice(0, PAGE).map((row) => ({
      id: row.id,
      appName: row.connected_apps.name,
      ownerEmail: row.owner_email,
      tool: row.tool,
      title: titleOf(row.tool),
      input: row.input,
      outcome: row.outcome,
      error: row.error,
      at: row.created_at,
      action: row.pyre_agent_actions
        ? {
            ...actionView(row.pyre_agent_actions),
            decidedAt: row.pyre_agent_actions.decided_at,
          }
        : null,
    })),
    more: rows.length > PAGE,
  };
}
