// Turning what the agent sent into suggestions worth storing: each one's kind
// and payload checked the same way an admin's approval will check them, so a
// suggestion that could never be approved is refused while the agent can
// still fix it. SOP edits arrive as find-and-replace hunks and leave here as
// the whole proposed document. Message edits arrive as the new title and/or
// body and leave with the message as it stood, to diff and to guard against. New cards leave with
// the people the agent named (active staff only) or else the board's default
// assignees, and the due date it gave or else one from their severity and
// importance. Inventory
// counts, new items and deliveries leave credited to the source's author at the
// source's time — or, for one Pyre Agent read out of a particular shift
// note, to that note's author at its time.
// Server-only.

import { todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSetting } from '@/lib/settings/store';
import { applyHunks, sectionHunk } from '@/lib/sops/sop-edit';
import { checkPayload } from './approve';
import { inventoryPhase, orderInventoryChanges } from './inventory-order';
import { dueDateFor, isImportance, isSeverity } from './priority';
import type { SourceRecord } from './sources';
import type { NewSuggestion } from './store';
import {
  checkRunSize,
  isSuggestionKind,
  MAX_RATIONALE,
  type SopHunk,
  type SuggestionKind,
} from './types';

export type IntakeResult =
  | { ok: true; suggestions: NewSuggestion[] }
  | { ok: false; status: 400 | 404 | 409 | 422; error: string; index?: number };

function asObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

/**
 * The agent names an SOP by slug and describes the change as hunks against
 * the current version — exact find-and-replace text, or a whole new section
 * (its markdown, and the heading it goes before, or the end); the stored
 * payload is the whole document with the hunks applied, plus the hunks
 * themselves for a later rebase.
 */
async function expandSopEdit(
  db: SupabaseClient,
  raw: Record<string, unknown>
): Promise<
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; status: 404 | 409 | 422; error: string }
> {
  const slug = typeof raw.slug === 'string' ? raw.slug.trim() : '';
  if (!slug) return { ok: false, status: 422, error: 'slug is required' };
  const { data } = await db
    .from('sops')
    .select('id, slug, title, content_md, current_version, archived')
    .eq('slug', slug)
    .maybeSingle();
  const sop = data as {
    id: string;
    slug: string;
    title: string;
    content_md: string;
    current_version: number;
    archived: boolean;
  } | null;
  if (!sop || sop.archived) return { ok: false, status: 422, error: `No active SOP "${slug}"` };
  if (raw.baseVersion !== undefined && raw.baseVersion !== sop.current_version) {
    return {
      ok: false,
      status: 409,
      error: `"${slug}" is at v${sop.current_version}; read it again and redo the edit`,
    };
  }
  const edits = Array.isArray(raw.edits) ? raw.edits : [];
  if (edits.length === 0) {
    return {
      ok: false,
      status: 422,
      error: 'edits must list at least one { find, replace } or { section, before? }',
    };
  }
  // Each edit is checked against the document as the ones before it leave
  // it, so a new section can go before a heading an earlier edit renamed.
  const hunks: SopHunk[] = [];
  let content = sop.content_md;
  for (const [i, entry] of edits.entries()) {
    const e = asObject(entry) ?? {};
    let hunk: SopHunk;
    if (typeof e.section === 'string') {
      const made = sectionHunk(content, {
        section: e.section,
        before: typeof e.before === 'string' ? e.before : null,
      });
      if (!made.ok) return { ok: false, status: 422, error: `edits[${i}]: ${made.error}` };
      hunk = made.hunk;
    } else if (typeof e.find === 'string' && typeof e.replace === 'string') {
      hunk = { find: e.find, replace: e.replace };
    } else {
      return {
        ok: false,
        status: 422,
        error: `edits[${i}] must be { find, replace } or { section, before? } text`,
      };
    }
    const applied = applyHunks(content, [hunk]);
    if (!applied.ok) {
      return { ok: false, status: 422, error: applied.error.replace('edits[0]', `edits[${i}]`) };
    }
    content = applied.content;
    hunks.push(hunk);
  }
  return {
    ok: true,
    payload: {
      sopId: sop.id,
      slug: sop.slug,
      baseVersion: sop.current_version,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : sop.title,
      contentMd: content,
      changeNote: typeof raw.changeNote === 'string' ? raw.changeNote : '',
      edits: hunks,
    },
  };
}

/**
 * The agent names a message by id and gives its new title, body, or both;
 * the stored payload carries both in full, plus the message as it stands
 * (for the diff, and the updated_at approving checks against).
 */
async function expandMessageEdit(
  db: SupabaseClient,
  raw: Record<string, unknown>
): Promise<
  { ok: true; payload: Record<string, unknown> } | { ok: false; status: 422; error: string }
> {
  const id = typeof raw.messageId === 'string' ? raw.messageId.trim() : '';
  const { data } = id
    ? await db
        .from('admin_messages')
        .select('id, title, body_md, updated_at, archived_at')
        .eq('id', id)
        .maybeSingle()
    : { data: null };
  const message = data as {
    id: string;
    title: string;
    body_md: string;
    updated_at: string;
  } | null;
  if (!message)
    return { ok: false, status: 422, error: 'messageId must name a message from get_messages' };
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title : message.title;
  const bodyMd = typeof raw.bodyMd === 'string' && raw.bodyMd.trim() ? raw.bodyMd : message.body_md;
  return {
    ok: true,
    payload: { messageId: message.id, title, bodyMd, baseUpdatedAt: message.updated_at },
  };
}

/**
 * The people the agent named for a card, lowercased, when every one is on the
 * active roster; an error naming the first that is not. The agent reads them
 * from the roster in its context, so anything else is a mistake (or an
 * address the text tried to slip in) for it to fix.
 */
export async function checkAssignees(
  db: SupabaseClient,
  raw: unknown
): Promise<{ ok: true; emails: string[] } | { ok: false; error: string }> {
  if (raw === undefined || raw === null) return { ok: true, emails: [] };
  if (!Array.isArray(raw) || !raw.every((e) => typeof e === 'string')) {
    return { ok: false, error: 'assigneeEmails must be a list of staff emails' };
  }
  const emails = [...new Set(raw.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (emails.length === 0) return { ok: true, emails: [] };
  const { data, error } = await db
    .from('staff')
    .select('email')
    .eq('active', true)
    .in('email', emails);
  if (error) return { ok: false, error: `could not check assignees: ${error.message}` };
  const known = new Set(
    ((data ?? []) as { email: string | null }[]).map((r) => (r.email ?? '').trim().toLowerCase())
  );
  const missing = emails.find((e) => !known.has(e));
  if (missing) {
    return {
      ok: false,
      error: `${missing} is not on the active staff roster; assign only people from staff, or leave assigneeEmails out`,
    };
  }
  return { ok: true, emails };
}

/**
 * A new card as the admin first sees it: on the people the agent named from
 * the thread ("Sam, can you order a case?"), or else the board's default
 * assignees, and due on the date the thread gave, or else when its severity
 * and importance say.
 */
async function fillCardDefaults(
  db: SupabaseClient,
  raw: Record<string, unknown>
): Promise<
  { ok: true; payload: Record<string, unknown> } | { ok: false; status: 422; error: string }
> {
  const named = await checkAssignees(db, raw.assigneeEmails);
  if (!named.ok) return { ok: false, status: 422, error: named.error };
  const board = typeof raw.board === 'string' ? raw.board.trim() : '';
  const { data } = board
    ? await db.from('boards').select('default_assignee_emails').eq('slug', board).maybeSingle()
    : { data: null };
  const defaults = (data as { default_assignee_emails: string[] | null } | null)
    ?.default_assignee_emails;
  const severity = isSeverity(raw.severity) ? raw.severity : null;
  const importance = isImportance(raw.importance) ? raw.importance : null;
  const hasDate = typeof raw.dueDate === 'string' && raw.dueDate.trim() !== '';
  const dueDate = hasDate
    ? raw.dueDate
    : dueDateFor(severity, importance, await getSetting('suggestions.dueDays'), todayEastern());
  return {
    ok: true,
    payload: {
      ...raw,
      assigneeEmails: named.emails.length > 0 ? named.emails : (defaults ?? []),
      dueDate,
    },
  };
}

/**
 * A count as the admin first sees it: credited to whoever wrote the source
 * (the person who looked at the shelf), at the time they wrote it. The agent
 * sends only the item and the number; a dry run has no source and leaves
 * both blank.
 */
function fillCountCredit(
  raw: Record<string, unknown>,
  source: Pick<SourceRecord, 'author' | 'recordedAt'> | undefined
): Record<string, unknown> {
  return {
    ...raw,
    countedBy: source?.author ?? null,
    countedAt: source?.recordedAt ?? null,
  };
}

/** Who an inventory suggestion's count is credited to, and when. */
export type CountCredit = Pick<SourceRecord, 'author' | 'recordedAt'>;

/**
 * Check the agent's list and shape it for storage. `source` is the record the
 * run is about, when there is one (a dry run has none). `credits` overrides,
 * by index, who an inventory count is credited to (a shift note Pyre Agent
 * read it from, rather than the conversation).
 */
export async function intakeSuggestions(
  db: SupabaseClient,
  raw: unknown,
  source?: SourceRecord,
  credits?: ReadonlyArray<CountCredit | undefined>
): Promise<IntakeResult> {
  if (!Array.isArray(raw))
    return { ok: false, status: 400, error: 'suggestions must be a list (it may be empty)' };
  const tooMany = checkRunSize(
    raw.map((entry) =>
      entry && typeof entry === 'object' ? (entry as { kind?: unknown }).kind : null
    )
  );
  if (tooMany) return { ok: false, status: 400, error: tooMany };

  const out: NewSuggestion[] = [];
  const newItemNames = new Set<string>();
  // Inventory counts are stored (and so applied) with every increase ahead
  // of every decrease (./inventory-order); `index` stays the agent's own, so
  // errors and credits point at what it sent.
  const ordered = orderInventoryChanges(
    raw.map((entry, index) => ({ entry, index })),
    ({ entry }) => {
      const o = asObject(entry);
      return inventoryPhase(o?.kind, asObject(o?.payload));
    }
  );
  // The stock an item is left with by the counts already taken in this run,
  // so "328 on hand" then "54 used" comes to 274, not to the record minus 54.
  const projected = new Map<string, number>();
  for (const { entry, index } of ordered) {
    const item = asObject(entry);
    if (!item) return { ok: false, status: 400, error: 'each suggestion must be an object', index };
    if (!isSuggestionKind(item.kind)) {
      return { ok: false, status: 422, error: `unknown kind ${JSON.stringify(item.kind)}`, index };
    }
    const kind: SuggestionKind = item.kind;
    let payload = asObject(item.payload);
    if (!payload) return { ok: false, status: 422, error: 'payload must be an object', index };

    if (kind === 'sop.edit') {
      const expanded = await expandSopEdit(db, payload);
      if (!expanded.ok) return { ...expanded, index };
      payload = expanded.payload;
    }
    if (kind === 'message.edit') {
      const expanded = await expandMessageEdit(db, payload);
      if (!expanded.ok) return { ...expanded, index };
      payload = expanded.payload;
    }
    if (kind === 'board_card.create') {
      const filled = await fillCardDefaults(db, payload);
      if (!filled.ok) return { ...filled, index };
      payload = filled.payload;
    }
    if (kind === 'inventory.count' || kind === 'inventory.create') {
      payload = fillCountCredit(payload, credits?.[index] ?? source);
    }
    if (kind === 'inventory_order.receive') {
      const credit = credits?.[index] ?? source;
      payload = {
        ...payload,
        receivedBy: credit?.author ?? null,
        receivedAt: credit?.recordedAt ?? null,
      };
    }

    if (kind === 'inventory.create') {
      const name = typeof payload.name === 'string' ? payload.name.trim().toLowerCase() : '';
      if (name && newItemNames.has(name)) {
        return {
          ok: false,
          status: 422,
          error: `${String(payload.name).trim()} is suggested as a new item twice; keep one`,
          index,
        };
      }
      newItemNames.add(name);
    }

    // A change on an item an earlier row in this run already counted is
    // checked as the total it leaves (a set on the same item), then kept a
    // change, so approving still applies it to the stock as it stands then.
    // A minus the stock cannot cover is filed all the same rather than lost:
    // a running tally may dip below zero, and on any other item the reviewer
    // sees it held until what came in is approved (or makes it a count).
    const itemId = kind === 'inventory.count' ? payload.itemId : undefined;
    const change = kind === 'inventory.count' ? payload.change : undefined;
    const base = typeof itemId === 'string' ? projected.get(itemId) : undefined;
    let checked: Awaited<ReturnType<typeof checkPayload>>;
    if (base !== undefined && typeof change === 'number' && Number.isFinite(change)) {
      const next = Math.round((base + change) * 100) / 100;
      const asSet = await checkPayload(db, kind, {
        ...payload,
        inStock: Math.max(0, next),
        change: null,
      });
      checked = asSet.ok
        ? {
            ...asSet,
            payload: {
              ...asSet.payload,
              change,
              previousInStock: base,
              inStock: (asSet.payload as { running?: boolean }).running ? next : Math.max(0, next),
            } as typeof asSet.payload,
          }
        : asSet;
    } else {
      checked = await checkPayload(db, kind, payload);
      if (!checked.ok && checked.detail?.belowZero === true && typeof itemId === 'string') {
        checked = {
          ok: true,
          payload: checked.detail.payload as Extract<typeof checked, { ok: true }>['payload'],
          target: { type: 'inventory_item', id: itemId },
        };
      }
    }
    if (checked.ok && kind === 'inventory.count') {
      const counted = checked.payload as { itemId: string; inStock: number };
      projected.set(counted.itemId, counted.inStock);
    }
    // A delivery lands first (./inventory-order): a later change in the run
    // is checked against the stock it leaves.
    if (checked.ok && kind === 'inventory_order.receive') {
      const delivery = checked.payload as {
        itemId: string | null;
        quantity: number;
        previousInStock: number | null;
      };
      // A line not on the list (a new fire pit) moves no stock.
      if (delivery.itemId) {
        const base = projected.get(delivery.itemId) ?? delivery.previousInStock ?? 0;
        projected.set(delivery.itemId, Math.round((base + delivery.quantity) * 100) / 100);
      }
    }
    if (!checked.ok) {
      return {
        ok: false,
        status: checked.status === 404 ? 422 : checked.status,
        error: checked.error,
        index,
      };
    }

    const confidence =
      typeof item.confidence === 'number' && item.confidence >= 0 && item.confidence <= 1
        ? item.confidence
        : null;
    out.push({
      kind,
      payload: checked.payload as unknown as Record<string, unknown>,
      rationale:
        typeof item.rationale === 'string' ? item.rationale.trim().slice(0, MAX_RATIONALE) : '',
      confidence,
      target: checked.target ?? null,
    });
  }
  return { ok: true, suggestions: out };
}
