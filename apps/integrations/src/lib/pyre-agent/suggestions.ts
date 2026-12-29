// SOP, message, inventory and customer-email changes (journeys, newsletter
// drafts, campaigns) Pyre Agent suggests in a conversation. Unlike its
// board and inventory proposals (./actions), which the asker applies as
// themselves, these go through the same suggestion pipeline as the shift-note
// suggester (lib/suggestions): checked by the same intake, stored in
// agent_suggestions with the conversation as the source, edited and approved
// with the same editors by the same people (admins and the Suggestions page),
// and listed in the same inbox. Someone who can decide suggestions does it
// right in the chat; anyone else's go to the admins, who are notified. The
// customer-email kinds are also decided by whoever holds the page the change
// lands on (lib/suggestions/email-kinds EMAIL_KIND_PAGES), in the chat or
// through /api/admin/suggestions; applying one checks that grant again.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess, SUGGESTIONS_HREF } from '@/components/admin/adminTools';
import { contentHash } from '@/lib/classify/hash';
import type { AgentSuggestionRow } from '@/lib/db';
import { canEditTemplate, isEditableTemplateKey } from '@/lib/email/templates/catalog';
import { conversationOf } from '@/lib/knowledge/conversation';
import { canViewMessage } from '@/lib/messages/access';
import { resolvePeopleFields } from '@/lib/pyre-agent/people';
import { getSetting } from '@/lib/settings/store';
import { canViewSop, type SopViewer } from '@/lib/sops/levels';
import { editSuggestion } from '@/lib/suggestions/approve';
import {
  EMAIL_KIND_PAGES,
  EMAIL_SUGGESTION_KINDS,
  isEmailSuggestionKind,
} from '@/lib/suggestions/email-kinds';
import { type CountCredit, intakeSuggestions } from '@/lib/suggestions/intake';
import { notifySuggestionsReady } from '@/lib/suggestions/notify';
import { createManualRun } from '@/lib/suggestions/runs';
import { type SourceRecord, SUGGESTION_SOURCES } from '@/lib/suggestions/sources';
import { insertSuggestions, loadSuggestion } from '@/lib/suggestions/store';
import {
  currentPayload,
  describeSuggestion,
  type InventorySuggestionKind,
  isInventorySuggestionKind,
  isUuid,
  MAX_INVENTORY_PER_RUN,
  type SuggestionKind,
  sourceHref,
} from '@/lib/suggestions/types';

/** The suggestion kinds Pyre Agent files; the rest are the shift-note suggester's. */
export const PYRE_AGENT_SUGGESTION_KINDS = [
  'sop.edit',
  'sop.create',
  'message.create',
  'message.edit',
  ...EMAIL_SUGGESTION_KINDS,
] as const;
export type PyreAgentSuggestionKind = (typeof PYRE_AGENT_SUGGESTION_KINDS)[number];

export function isPyreAgentSuggestionKind(value: unknown): value is PyreAgentSuggestionKind {
  return (
    typeof value === 'string' && (PYRE_AGENT_SUGGESTION_KINDS as readonly string[]).includes(value)
  );
}

/** Whether this person decides suggestions themselves (as on Shift Notes and the inbox). */
export function canDecideSuggestions(access: PageAccess): boolean {
  return access.isAdmin || canViewPage(access, SUGGESTIONS_HREF);
}

/**
 * Whether this person decides one kind of suggestion: everyone who decides
 * suggestions, and for a customer-email kind, whoever holds the page it
 * lands on (a journey edit, the Journeys page). A staff email's wording is
 * the admins' alone (catalog canEditTemplate), so the payload says which
 * template an email_template.edit is for.
 */
export function canDecideSuggestion(
  access: PageAccess,
  kind: SuggestionKind,
  payload?: unknown
): boolean {
  if (kind === 'email_template.edit') {
    const key = (payload as { key?: unknown } | null | undefined)?.key;
    if (isEditableTemplateKey(key) && !canEditTemplate(access, key)) return false;
  }
  if (canDecideSuggestions(access)) return true;
  return isEmailSuggestionKind(kind) && canViewPage(access, EMAIL_KIND_PAGES[kind]);
}

/** The kinds this person decides beyond the whole queue (the email kinds their pages cover). */
export function decidableKinds(access: PageAccess): SuggestionKind[] {
  return EMAIL_SUGGESTION_KINDS.filter((kind) => canViewPage(access, EMAIL_KIND_PAGES[kind]));
}

export type SuggestResult =
  | {
      ok: true;
      suggestion: { id: string; kind: SuggestionKind; summary: string; status: string };
      /** Who decides it: the asker, in the chat, or the admins. */
      reviewer: 'you' | 'admins';
    }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 500; error: string };

/**
 * The conversation as a suggestion source. Its first question is logged as
 * the turn starts, so it is almost always there; if the log is behind, the
 * suggestion still files against the conversation under the asker's name.
 */
async function conversationSource(
  db: SupabaseClient,
  conversationId: string,
  email: string
): Promise<SourceRecord> {
  const loaded = await SUGGESTION_SOURCES.pyre_agent.load(db, conversationId).catch(() => null);
  if (loaded) return { ...loaded, author: loaded.author || email };
  const now = new Date().toISOString();
  return {
    type: 'pyre_agent',
    id: conversationId,
    text: '',
    hash: contentHash(''),
    label: 'Pyre Agent chat',
    href: sourceHref('pyre_agent', conversationId),
    closed: false,
    closedByPerson: false,
    hasMedia: false,
    author: email,
    recordedAt: now,
  };
}

/**
 * Refuses what the asker could not see themselves: an SOP or message outside
 * their access. A new SOP acts on nothing that exists, so anyone may suggest
 * one; only an admin can approve it.
 */
async function checkReach(
  db: SupabaseClient,
  viewer: SopViewer,
  access: PageAccess,
  kind: PyreAgentSuggestionKind,
  payload: Record<string, unknown>
): Promise<string | null> {
  // A journey, newsletter or campaign change needs the page it lands on.
  if (isEmailSuggestionKind(kind) && !canViewPage(access, EMAIL_KIND_PAGES[kind])) {
    return `Suggesting this needs the ${EMAIL_KIND_PAGES[kind]} page, which this person does not hold`;
  }
  if (kind === 'sop.edit') {
    const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
    const { data } = slug
      ? await db
          .from('sops')
          .select('view_roles, edit_roles, view_emails, edit_emails, archived')
          .eq('slug', slug)
          .maybeSingle()
      : { data: null };
    if (!data || !canViewSop(viewer, data as Parameters<typeof canViewSop>[1])) {
      return `No SOP "${slug}" this person can read; use list_sops for the slugs`;
    }
  }
  if (kind === 'message.edit') {
    const id = typeof payload.messageId === 'string' ? payload.messageId : '';
    const { data } = id
      ? await db
          .from('admin_messages')
          .select(
            'author_email, audience_roles, audience_emails, archived_at, sent_at, shared_with'
          )
          .eq('id', id)
          .maybeSingle()
      : { data: null };
    if (!data || !canViewMessage(viewer, data as Parameters<typeof canViewMessage>[1])) {
      return 'No message with that id this person can read; use get_messages for the ids';
    }
  }
  return null;
}

/**
 * Check one suggestion from the conversation and file it pending, the way
 * the suggester files a shift note's. Each call is its own run, closed as it
 * is filed; a later suggestion never supersedes an earlier one.
 */
export async function suggestFromConversation(
  db: SupabaseClient,
  access: PageAccess,
  context: { email: string; viewer: SopViewer; sessionId: string },
  kind: PyreAgentSuggestionKind,
  input: { payload: Record<string, unknown>; rationale: string }
): Promise<SuggestResult> {
  if (!(await getSetting('suggestions.enabled'))) {
    return {
      ok: false,
      status: 409,
      error:
        'Suggestions are turned off in Settings, so this cannot be filed; tell the person to make the change on the page itself, or ask an admin to turn suggestions on',
    };
  }
  const unreachable = await checkReach(db, context.viewer, access, kind, input.payload);
  if (unreachable) return { ok: false, status: 422, error: unreachable };

  const conversationId = await conversationOf(db, context.email, context.sessionId);
  const source = await conversationSource(db, conversationId, context.email);
  const intake = await intakeSuggestions(
    db,
    [{ kind, payload: input.payload, rationale: input.rationale }],
    source
  );
  if (!intake.ok) return { ok: false, status: intake.status, error: intake.error };

  const run = await createManualRun(db, source, context.email);
  if (!run.ok) return { ok: false, status: 500, error: run.error };
  const saved = await insertSuggestions(db, run.run, intake.suggestions, context.sessionId);
  if ('error' in saved) return { ok: false, status: 500, error: saved.error };
  const row = saved.rows[0] as AgentSuggestionRow | undefined;
  if (!row) return { ok: false, status: 500, error: 'The suggestion was not saved' };

  // Someone who decides suggestions reviews this one in the chat right now;
  // anyone else's waits for the admins, so they are told.
  const reviewer = canDecideSuggestion(access, kind, row.payload) ? 'you' : 'admins';
  if (reviewer === 'admins') await notifySuggestionsReady(db, source, saved.rows);

  return {
    ok: true,
    suggestion: {
      id: row.id,
      kind: row.kind,
      summary: describeSuggestion(row.kind, row.payload),
      status: row.status,
    },
    reviewer,
  };
}

export type ReviseResult =
  | {
      ok: true;
      suggestion: { id: string; kind: SuggestionKind; summary: string; status: string };
    }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 500; error: string };

/**
 * A pending suggestion's current form with the fields the model changed laid
 * over it. Top-level fields are replaced whole; everything it did not send —
 * the ids and the people it never sees among them — stays as it was. Pure.
 */
export function mergeRevision(
  current: unknown,
  changes: Record<string, unknown>
): Record<string, unknown> {
  const base =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : {};
  return { ...base, ...changes };
}

/**
 * Revise a pending suggestion from the conversation, on the feedback of the
 * person in it ("Chat about this" on its card). It is saved as their working
 * copy, exactly as if they had edited the card by hand (lib/suggestions
 * editSuggestion: shape-checked, the agent's original kept to reset to), so
 * only someone who decides this suggestion can have it revised, and nothing
 * is applied until they approve it. The model never holds an address, so a
 * people field it sends (who a task is on, who a message is for) comes as
 * names or staff ids and is turned into roster addresses here (./people).
 */
export async function reviseFromConversation(
  db: SupabaseClient,
  access: PageAccess,
  input: { id: string; changes: Record<string, unknown>; by: string }
): Promise<ReviseResult> {
  if (Object.keys(input.changes).length === 0) {
    return { ok: false, status: 400, error: 'changes must name at least one field to replace' };
  }
  const row = await loadSuggestion(db, input.id);
  // Someone else's reads exactly like a missing one.
  if (!row || !canDecideSuggestion(access, row.kind, currentPayload(row))) {
    return {
      ok: false,
      status: row ? 403 : 404,
      error: row
        ? 'This person does not decide this suggestion, so it cannot be revised for them; they can tell an admin what should change'
        : 'No suggestion with that id',
    };
  }
  if (row.status !== 'pending') {
    return {
      ok: false,
      status: 409,
      error: `This suggestion is already ${row.status}, so it can no longer be revised`,
    };
  }
  const people = await resolvePeopleFields(row.kind, input.changes);
  if (!people.ok) return { ok: false, status: 422, error: `${people.error}. Nothing was saved.` };
  const saved = await editSuggestion(db, input.id, {
    payload: mergeRevision(currentPayload(row), people.changes),
    by: input.by,
  });
  if (!saved.ok) {
    return {
      ok: false,
      status: saved.status,
      error:
        saved.status === 422
          ? `${saved.error}. Nothing was saved. Send the whole field in the shape get_suggestions (full) showed it; for who a task is on or who a message is for, send full names or staff ids; who counted or received stock can only be changed on the card.`
          : saved.error,
    };
  }
  const next = saved.suggestion;
  return {
    ok: true,
    suggestion: {
      id: next.id,
      kind: next.kind,
      summary: describeSuggestion(next.kind, currentPayload(next)),
      status: next.status,
    },
  };
}

/** One inventory change Pyre Agent read out of a shift note. */
export interface InventoryChangeInput {
  kind: InventorySuggestionKind;
  payload: Record<string, unknown>;
  rationale: string;
  /** The shift note it was read from: the count is credited to its author, at its time. */
  shiftNoteId: string | null;
}

export type SuggestManyResult =
  | {
      ok: true;
      suggestions: { id: string; kind: SuggestionKind; summary: string; status: string }[];
      reviewer: 'you' | 'admins';
    }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 500; error: string; index?: number };

/** Parse the agent's list of inventory changes; an error names the entry to fix. */
export function parseInventoryChanges(
  raw: unknown
): { ok: true; changes: InventoryChangeInput[] } | { ok: false; error: string; index?: number } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: 'changes must list at least one inventory change' };
  }
  if (raw.length > MAX_INVENTORY_PER_RUN) {
    return { ok: false, error: `At most ${MAX_INVENTORY_PER_RUN} changes at once` };
  }
  const changes: InventoryChangeInput[] = [];
  for (const [index, entry] of raw.entries()) {
    const o =
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : null;
    if (!o || !isInventorySuggestionKind(o.kind)) {
      return {
        ok: false,
        error: 'kind must be inventory.count, inventory.create or inventory_order.receive',
        index,
      };
    }
    const { kind, rationale, shiftNoteId, ...payload } = o;
    if (shiftNoteId !== undefined && shiftNoteId !== null && !isUuid(shiftNoteId)) {
      return { ok: false, error: 'shiftNoteId must be a note id from get_shift_notes', index };
    }
    changes.push({
      kind,
      payload,
      rationale: typeof rationale === 'string' ? rationale : '',
      shiftNoteId: (shiftNoteId as string | null | undefined) ?? null,
    });
  }
  return { ok: true, changes };
}

/**
 * The shift notes the changes were read from, as count credits: each note's
 * author and time. Only notes the asker can read themselves count — every
 * note for an admin, otherwise the team's notes and their own — so nobody
 * can credit a count to a note they could not open.
 */
async function noteCredits(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  changes: readonly InventoryChangeInput[]
): Promise<
  { ok: true; credits: (CountCredit | undefined)[] } | { ok: false; error: string; index: number }
> {
  const ids = [...new Set(changes.map((c) => c.shiftNoteId).filter((id): id is string => !!id))];
  const readable = new Map<string, CountCredit>();
  if (ids.length > 0) {
    const { data, error } = await db
      .from('shift_notes')
      .select('id, author_email, admin_only, created_at')
      .in('id', ids);
    if (error) throw new Error(error.message);
    for (const note of (data ?? []) as {
      id: string;
      author_email: string;
      admin_only: boolean;
      created_at: string;
    }[]) {
      const author = note.author_email.trim().toLowerCase();
      if (access.isAdmin || !note.admin_only || author === email) {
        readable.set(note.id, { author, recordedAt: note.created_at });
      }
    }
  }
  const credits: (CountCredit | undefined)[] = [];
  for (const [index, change] of changes.entries()) {
    if (!change.shiftNoteId) {
      credits.push(undefined);
      continue;
    }
    const credit = readable.get(change.shiftNoteId);
    if (!credit) {
      return {
        ok: false,
        error: 'No shift note with that id; use get_shift_notes for the ids',
        index,
      };
    }
    credits.push(credit);
  }
  return { ok: true, credits };
}

/**
 * File a batch of inventory changes — counts on items the list has and new
 * items for supplies it doesn't — that Pyre Agent read out of shift notes,
 * as one run, so they are reviewed (and approved) together. Each count is
 * credited to the note it came from; one with no note, to the asker.
 */
export async function suggestInventoryFromConversation(
  db: SupabaseClient,
  access: PageAccess,
  context: { email: string; sessionId: string },
  changes: readonly InventoryChangeInput[]
): Promise<SuggestManyResult> {
  if (!(await getSetting('suggestions.enabled'))) {
    return {
      ok: false,
      status: 409,
      error:
        'Suggestions are turned off in Settings, so these cannot be filed; offer to propose the counts with propose_inventory_update instead, or ask an admin to turn suggestions on',
    };
  }
  const credited = await noteCredits(db, access, context.email, changes);
  if (!credited.ok) return { ok: false, status: 422, error: credited.error, index: credited.index };

  const conversationId = await conversationOf(db, context.email, context.sessionId);
  const source = await conversationSource(db, conversationId, context.email);
  const intake = await intakeSuggestions(
    db,
    changes.map((c) => ({ kind: c.kind, payload: c.payload, rationale: c.rationale })),
    source,
    credited.credits
  );
  if (!intake.ok) {
    return {
      ok: false,
      status: intake.status,
      error: intake.error,
      ...(intake.index !== undefined ? { index: intake.index } : {}),
    };
  }

  const run = await createManualRun(db, source, context.email);
  if (!run.ok) return { ok: false, status: 500, error: run.error };
  const saved = await insertSuggestions(db, run.run, intake.suggestions, context.sessionId);
  if ('error' in saved) return { ok: false, status: 500, error: saved.error };

  const reviewer = canDecideSuggestions(access) ? 'you' : 'admins';
  if (reviewer === 'admins') await notifySuggestionsReady(db, source, saved.rows);

  return {
    ok: true,
    suggestions: saved.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      summary: describeSuggestion(row.kind, row.payload),
      status: row.status,
    })),
    reviewer,
  };
}
