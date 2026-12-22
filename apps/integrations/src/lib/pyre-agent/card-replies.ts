// What Pyre Agent's replies on a task came with: the changes it proposed and
// the suggestions it filed while answering each mention, so the task's thread
// can draw them under the reply the way the chat draws them under an answer.
//
// A reply's work is what was made in its conversation while its mention ran:
// the task's conversation takes one turn at a time, so that window is the
// mention's alone. Who sees what follows the chat: a proposed change is shown
// to the person who asked (the only one who may apply it), and a suggestion
// to whoever decides its kind, and to whoever asked for it. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { PageAccess } from '@/components/admin/adminTools';
import type { AgentSuggestionRow, PyreAgentActionRow } from '@/lib/db';
import { getPeopleNames } from '@/lib/sops/people';
import { resolveLinks } from '@/lib/suggestions/store';
import {
  currentPayload,
  type SuggestionKind,
  type SuggestionResultLink,
  type SuggestionView,
} from '@/lib/suggestions/types';
import { actionView } from './actions';
import { canDecideSuggestion, canDecideSuggestions, decidableKinds } from './suggestions';
import type { ActionView } from './types';

/** One reply's work: its proposed changes, and the ids of the suggestions it filed. */
export interface CardReplyWork {
  actions: ActionView[];
  suggestionIds: string[];
}

/** A card's replies' work, keyed by the reply comment's event id. */
export interface CardAgentWork {
  replies: Record<string, CardReplyWork>;
  /** The suggestions those ids name, with what the cards need (as /api/admin/agent-actions gives the chat). */
  suggestions: {
    items: SuggestionView[];
    results: Record<string, SuggestionResultLink>;
    targets: Record<string, SuggestionResultLink>;
    people: Record<string, string>;
    canDecide: boolean;
    decidableKinds: SuggestionKind[];
  };
}

interface MentionWindow {
  reply_event_id: string;
  session_id: string;
  started_at: string;
  finished_at: string | null;
}

/** Replies read back for one card: plenty for a thread. */
const MAX_REPLIES = 40;
const MAX_ROWS = 200;

function within(at: string, run: MentionWindow): boolean {
  const time = new Date(at).getTime();
  return (
    time >= new Date(run.started_at).getTime() &&
    time <= (run.finished_at ? new Date(run.finished_at).getTime() : Number.POSITIVE_INFINITY)
  );
}

/**
 * The work behind the agent's replies on a card, for this viewer; null when
 * there is none for them. Never throws: the thread loads without it.
 */
export async function cardAgentWork(
  db: SupabaseClient,
  cardId: string,
  viewer: { email: string; access: PageAccess }
): Promise<CardAgentWork | null> {
  try {
    const { data: mentionRows, error } = await db
      .from('pyre_agent_card_mentions')
      .select('reply_event_id, session_id, started_at, finished_at')
      .eq('card_id', cardId)
      .not('reply_event_id', 'is', null)
      .not('session_id', 'is', null)
      .order('started_at', { ascending: false })
      .limit(MAX_REPLIES);
    if (error) return null;
    const runs = (mentionRows ?? []) as MentionWindow[];
    if (runs.length === 0) return null;
    const sessions = [...new Set(runs.map((run) => run.session_id))];

    // Proposed changes: the viewer's own, in the turn that proposed them.
    const { data: actionRows } = await db
      .from('pyre_agent_actions')
      .select('*')
      .in('session_id', sessions)
      .eq('asked_by', viewer.email)
      .order('created_at', { ascending: true })
      .limit(MAX_ROWS);

    // Suggestions are filed under the conversation, which a later session continues.
    const { data: linkRows } = await db
      .from('pyre_agent_session_links')
      .select('session_id, conversation_id')
      .in('session_id', sessions);
    const conversationOf = new Map(sessions.map((id) => [id, id]));
    for (const link of (linkRows ?? []) as { session_id: string; conversation_id: string }[]) {
      conversationOf.set(link.session_id, link.conversation_id);
    }
    const { data: runRows } = await db
      .from('agent_suggestion_runs')
      .select('id, source_id, requested_by')
      .eq('source_type', 'pyre_agent')
      .in('source_id', [...new Set(conversationOf.values())])
      .limit(MAX_ROWS);
    const filed = new Map(
      ((runRows ?? []) as { id: string; source_id: string; requested_by: string | null }[]).map(
        (run) => [run.id, run]
      )
    );
    let suggestionRows: AgentSuggestionRow[] = [];
    if (filed.size > 0) {
      const { data: found } = await db
        .from('agent_suggestions')
        .select('*')
        .in('run_id', [...filed.keys()])
        .neq('status', 'superseded')
        .order('created_at', { ascending: true })
        .limit(MAX_ROWS);
      suggestionRows = ((found ?? []) as AgentSuggestionRow[]).filter(
        (row) =>
          filed.get(row.run_id)?.requested_by === viewer.email ||
          canDecideSuggestion(viewer.access, row.kind, currentPayload(row))
      );
    }

    const replies: Record<string, CardReplyWork> = {};
    const shown: AgentSuggestionRow[] = [];
    for (const run of runs) {
      const actions = ((actionRows ?? []) as PyreAgentActionRow[])
        .filter((row) => row.session_id === run.session_id && within(row.created_at, run))
        .map(actionView);
      const conversationId = conversationOf.get(run.session_id);
      const suggestions = suggestionRows.filter(
        (row) => filed.get(row.run_id)?.source_id === conversationId && within(row.created_at, run)
      );
      if (actions.length === 0 && suggestions.length === 0) continue;
      replies[run.reply_event_id] = { actions, suggestionIds: suggestions.map((row) => row.id) };
      shown.push(...suggestions);
    }
    if (Object.keys(replies).length === 0) return null;

    const links = await resolveLinks(db, shown);
    const people = await getPeopleNames(
      shown.flatMap((row) => [row.decided_by, row.edited_by]).filter((e): e is string => !!e)
    );
    return {
      replies,
      suggestions: {
        items: shown.map((row) => ({ ...row, sourceChanged: false })),
        results: links.results,
        targets: links.targets,
        people,
        canDecide: canDecideSuggestions(viewer.access),
        decidableKinds: decidableKinds(viewer.access),
      },
    };
  } catch (error) {
    console.error('[card-replies] could not read the replies’ work:', error);
    return null;
  }
}
