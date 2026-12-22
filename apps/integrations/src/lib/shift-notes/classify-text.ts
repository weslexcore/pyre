// What the classifier reads for a shift note: the note, then the replies
// written under it, oldest first. A reply can settle what the note raised
// ("ordered the part") or raise something new, so the note's signals and the
// status they lead to (./triage) follow the whole thread. A note nobody has
// replied to reads as its body alone, so its saved classification still
// matches and it is not read again.

import { MAX_CLASSIFY_TEXT } from '@pyre/signals-core';
import type { SupabaseClient } from '@supabase/supabase-js';

const REPLIES_HEADING = 'Replies under this note, oldest first:';

/** The note and its replies as one text, kept within what the classifier takes. */
export function noteClassifyText(body: string, replies: readonly string[]): string {
  const written = replies.map((reply) => reply.trim()).filter(Boolean);
  const build = (kept: readonly string[]) =>
    kept.length === 0
      ? body
      : [body, REPLIES_HEADING, ...kept.map((reply) => `Reply: ${reply}`)].join('\n\n');
  // Too long: the oldest replies go first, since the newest say where things stand.
  let kept = written;
  while (kept.length > 1 && build(kept).length > MAX_CLASSIFY_TEXT) kept = kept.slice(1);
  return build(kept);
}

/** The comments under each note, oldest first, keyed by note id. Events are not replies. */
async function repliesByNote(
  db: SupabaseClient,
  noteIds: readonly string[]
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (noteIds.length === 0) return out;
  const { data, error } = await db
    .from('shift_note_replies')
    .select('id, note_id, body')
    .in('note_id', [...noteIds])
    .eq('kind', 'comment')
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(error.message);
  for (const row of (data ?? []) as { note_id: string; body: string }[]) {
    const list = out.get(row.note_id);
    if (list) list.push(row.body);
    else out.set(row.note_id, [row.body]);
  }
  return out;
}

/** One note's text for the classifier, or null when the note does not exist. */
export async function loadNoteClassifyText(db: SupabaseClient, id: string): Promise<string | null> {
  const { data } = await db.from('shift_notes').select('body').eq('id', id).maybeSingle();
  const body = (data as { body: string } | null)?.body;
  if (body === undefined) return null;
  const replies = await repliesByNote(db, [id]);
  return noteClassifyText(body, replies.get(id) ?? []);
}

/** Many notes' texts for the classifier, keyed by id; notes that don't exist are absent. */
export async function loadNoteClassifyTexts(
  db: SupabaseClient,
  ids: readonly string[]
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await db
    .from('shift_notes')
    .select('id, body')
    .in('id', [...ids]);
  if (error) throw new Error(error.message);
  const notes = (data ?? []) as { id: string; body: string }[];
  const replies = await repliesByNote(
    db,
    notes.map((note) => note.id)
  );
  return new Map(
    notes.map((note) => [note.id, noteClassifyText(note.body, replies.get(note.id) ?? [])])
  );
}

/**
 * A reply was written, edited or deleted: have the classifier read the
 * thread again. Best-effort; never throws, since the reply is already saved.
 */
export async function noteTextAfterReply(
  db: SupabaseClient,
  noteId: string
): Promise<string | null> {
  try {
    return await loadNoteClassifyText(db, noteId);
  } catch (error) {
    console.error(`[shift-notes] could not read note ${noteId} for the classifier:`, error);
    return null;
  }
}
