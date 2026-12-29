// Shared setup for the suggester evals. Each eval writes a fixture shift note
// (and, where it needs one, an open card) into the database `eve dev` reads —
// SUPABASE_URL / SUPABASE_AGENTS_SECRET_KEY pointed at a local or staging
// database, never production — opens a suggester session on it the way the
// integrations app does, and removes the fixtures afterwards. The session
// carries no run, so save_suggestions only validates (dry run) and nothing is
// filed for review.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EveEvalTurn } from 'eve/evals';
import { getDb } from '../../agent/lib/db';

const EVAL_AUTHOR = 'suggester-eval@pyresauna.test';

export async function withShiftNote<T>(
  body: string,
  noteDate: string,
  fn: (noteId: string) => Promise<T>
): Promise<T> {
  const db = getDb();
  const { data, error } = await db
    .from('shift_notes')
    .insert({ body, note_date: noteDate, author_email: EVAL_AUTHOR })
    .select('id')
    .single();
  if (error) throw new Error(`fixture note: ${error.message}`);
  const id = (data as { id: string }).id;
  try {
    return await fn(id);
  } finally {
    await db.from('shift_notes').delete().eq('id', id);
  }
}

/** A photo attached to the note, from evals/fixtures; the file goes afterwards, its row with the note. */
export async function withNotePhoto<T>(
  noteId: string,
  fixture: string,
  fn: () => Promise<T>
): Promise<T> {
  const db = getDb();
  const bytes = await readFile(join(process.cwd(), 'evals', 'fixtures', fixture));
  const path = `shift-notes/${noteId}/${fixture}`;
  const bucket = db.storage.from('shift-note-media');
  const { error: uploadError } = await bucket.upload(path, bytes, { contentType: 'image/png' });
  if (uploadError) throw new Error(`fixture photo: ${uploadError.message}`);
  try {
    const { error } = await db.from('shift_note_attachments').insert({
      note_id: noteId,
      storage_path: path,
      file_name: fixture,
      mime_type: 'image/png',
      size_bytes: bytes.byteLength,
      kind: 'photo',
      uploaded_by: EVAL_AUTHOR,
    });
    if (error) throw new Error(`fixture photo row: ${error.message}`);
    return await fn();
  } finally {
    await bucket.remove([path]);
  }
}

/** An open card on the Tasks board, removed afterwards. */
export async function withOpenCard<T>(
  title: string,
  notes: string,
  fn: (cardId: string) => Promise<T>
): Promise<T> {
  const db = getDb();
  const { data: board } = await db
    .from('boards')
    .select('id, goal_id')
    .eq('slug', 'goals')
    .single();
  const { data: column } = await db
    .from('board_columns')
    .select('id')
    .eq('board_id', (board as { id: string }).id)
    .eq('kind', 'open')
    .eq('archived', false)
    .order('sort_order')
    .limit(1)
    .single();
  const { data, error } = await db
    .from('board_cards')
    .insert({
      board_id: (board as { id: string }).id,
      goal_id: (board as { goal_id: string | null }).goal_id,
      column_id: (column as { id: string }).id,
      title,
      notes_md: notes,
      created_by: EVAL_AUTHOR,
    })
    .select('id')
    .single();
  if (error) throw new Error(`fixture card: ${error.message}`);
  const id = (data as { id: string }).id;
  try {
    return await fn(id);
  } finally {
    await db.from('board_cards').delete().eq('id', id);
  }
}

/**
 * A live shift on `date` with the eval author and one more person on it,
 * both scheduled for the same hours; removed afterwards (assignments
 * cascade with the shift).
 */
export async function withCrewedShift<T>(
  input: { date: string; other: string; startsAt: string; endsAt: string },
  fn: (assignments: { author: string; other: string }) => Promise<T>
): Promise<T> {
  const db = getDb();
  const { data: staff, error: staffError } = await db
    .from('staff')
    .insert([
      { display_name: 'Eval Author', email: EVAL_AUTHOR },
      { display_name: input.other, email: null },
    ])
    .select('id, email');
  if (staffError) throw new Error(`fixture staff: ${staffError.message}`);
  const rows = (staff ?? []) as { id: string; email: string | null }[];
  const authorId = rows.find((r) => r.email === EVAL_AUTHOR)?.id as string;
  const otherId = rows.find((r) => r.email === null)?.id as string;
  let shiftId: string | null = null;
  try {
    const { data: shift, error: shiftError } = await db
      .from('shifts')
      .insert({
        shift_date: input.date,
        label: 'Eval evening',
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        source: 'manual',
      })
      .select('id')
      .single();
    if (shiftError) throw new Error(`fixture shift: ${shiftError.message}`);
    shiftId = (shift as { id: string }).id;
    const { data: assigned, error: assignError } = await db
      .from('shift_assignments')
      .insert(
        [authorId, otherId].map((staffId) => ({
          shift_id: shiftId,
          staff_id: staffId,
          starts_at: input.startsAt,
          ends_at: input.endsAt,
        }))
      )
      .select('id, staff_id');
    if (assignError) throw new Error(`fixture assignments: ${assignError.message}`);
    const byStaff = new Map(
      ((assigned ?? []) as { id: string; staff_id: string }[]).map((a) => [a.staff_id, a.id])
    );
    return await fn({
      author: byStaff.get(authorId) as string,
      other: byStaff.get(otherId) as string,
    });
  } finally {
    if (shiftId) await db.from('shifts').delete().eq('id', shiftId);
    await db.from('staff').delete().in('id', [authorId, otherId]);
  }
}

/**
 * An active inventory item with a stock on record, removed afterwards (its
 * history cascades with it). `running` makes it a running tally, the way
 * the towels are kept.
 */
export async function withInventoryItem<T>(
  input: { name: string; inStock: number; reorderAt?: number; running?: boolean },
  fn: (itemId: string) => Promise<T>
): Promise<T> {
  const db = getDb();
  const { data, error } = await db
    .from('inventory')
    .insert({
      name: input.name,
      in_stock: input.inStock,
      reorder_at: input.reorderAt ?? null,
      ...(input.running ? { stock_mode: 'running' } : {}),
      created_by: EVAL_AUTHOR,
      last_counted_at: new Date().toISOString(),
      last_counted_by: EVAL_AUTHOR,
    })
    .select('id')
    .single();
  if (error) throw new Error(`fixture inventory item: ${error.message}`);
  const id = (data as { id: string }).id;
  try {
    return await fn(id);
  } finally {
    await db.from('inventory').delete().eq('id', id);
  }
}

/** An open order with one line for `itemId`, removed afterwards. */
export async function withOpenOrder<T>(
  input: { itemId: string; itemName: string; quantity: number; vendor: string },
  fn: (lineId: string) => Promise<T>
): Promise<T> {
  const db = getDb();
  const { data: order, error } = await db
    .from('inventory_purchase_orders')
    .insert({ vendor: input.vendor, created_by: EVAL_AUTHOR })
    .select('id')
    .single();
  if (error) throw new Error(`fixture order: ${error.message}`);
  const orderId = (order as { id: string }).id;
  try {
    const { data: line, error: lineError } = await db
      .from('inventory_purchase_order_lines')
      .insert({
        order_id: orderId,
        item_id: input.itemId,
        item_name: input.itemName,
        quantity: input.quantity,
      })
      .select('id')
      .single();
    if (lineError) throw new Error(`fixture order line: ${lineError.message}`);
    return await fn((line as { id: string }).id);
  } finally {
    await db.from('inventory_purchase_orders').delete().eq('id', orderId);
  }
}

/** The headers the integrations app sends when it starts the suggester on a note. */
export function suggesterHeaders(noteId: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    'x-pyre-agent': 'suggester',
    'x-pyre-suggest-source': `shift_note:${noteId}`,
  };
}

export const OPENING_MESSAGE =
  'Suggest follow-up actions for the record in your context. Start with get_suggestion_context, and finish with exactly one save_suggestions call, even if it is empty.';

export interface SavedSuggestion {
  kind: string;
  payload: Record<string, unknown>;
}

/** What the agent last tried to save (a rejected save is retried with the whole list). */
export function lastSaved(turn: EveEvalTurn): SavedSuggestion[] {
  const saves = turn.toolCalls.filter((call) => call.name === 'save_suggestions');
  const input = saves[saves.length - 1]?.input as { suggestions?: SavedSuggestion[] } | undefined;
  return input?.suggestions ?? [];
}

/** The saved list, typed, inside a satisfies() predicate. */
export const asSaved = (value: unknown): SavedSuggestion[] => value as SavedSuggestion[];
