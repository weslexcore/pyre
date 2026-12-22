// Replies on a shift note: the thread under each entry of /admin/shift-notes
// where an admin responds — "ordered the part", "good call, thanks" — and the
// author replies back, so the conversation stays on the note it is about.
// Whoever can see the note may reply; a reply is visible to whoever can see
// the note (everyone, on a shared note), unless an admin marked it private,
// which keeps it among the admins. Editing and deleting a reply is
// its author or an admin. Author identity always comes from the session.
//
// The thread is the note's whole activity: these comments, plus the events
// the app records for status changes, edits, and the classifier's answers (see
// lib/shift-notes/activity). Events are history — they come back in reads
// but can't be edited or deleted here. The page reads every thread on the
// notes route (GET /api/admin/shift-notes); GET here refreshes one note and
// its thread, e.g. once the classifier's answer (and any triage it led to)
// has landed.
//
// Writing or editing a reply also has the suggestion agent look at the note
// again, thread and all (lib/suggestions/trigger maybeSuggestAfterReply), when
// automatic suggestions are on and the note is still open: a reply that
// answers the note — "we have 2 left, order a case", "yes, stay until 9" —
// becomes suggestions the way the note itself would have. That runs after
// the response has gone out.
//
//   GET    ?noteId=<uuid>               → { note, replies, people }
//   POST   { noteId, body, isPrivate? } → { reply, people }
//   PATCH  { id, body?, isPrivate? }    → { reply, people }
//   DELETE ?id=<uuid>                   → { ok: true }

import { waitUntil } from '@vercel/functions';
import type { APIRoute } from 'astro';
import { SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import { type AdminGate, assertSameOrigin, requirePage } from '@/lib/auth/admin';
import { scheduleClassification } from '@/lib/classify/dispatch';
import { getDb, type ShiftNoteReplyRow, type ShiftNoteRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, dbError, isUuid, json } from '@/lib/http/route';
import { mentionedAddresses } from '@/lib/mentions';
import { notifyShiftNoteReply, notifyShiftNoteReplyEdited } from '@/lib/notifications/shift-notes';
import { canReply, canSeeNote, canSeeReply, canTouchReply } from '@/lib/shift-notes/access';
import { noteTextAfterReply } from '@/lib/shift-notes/classify-text';
import { normalizeReplyBody } from '@/lib/shift-notes/validate';
import { getPeopleShortNames } from '@/lib/sops/people';
import { maybeSuggestAfterReply } from '@/lib/suggestions/trigger';

type Db = NonNullable<ReturnType<typeof getDb>>;

function viewerOf(gate: AdminGate) {
  return { email: normalizeEmail(gate.user.email), isAdmin: gate.access.isAdmin };
}

/** Names for who wrote and edited each reply, and for whoever it @-mentions. */
function peopleFor(...replies: ShiftNoteReplyRow[]) {
  return getPeopleShortNames(
    replies.flatMap((r) => [
      r.author_email ?? '',
      r.updated_by ?? '',
      r.data?.requested_by ?? '',
      ...mentionedAddresses(r.body),
    ])
  );
}

/**
 * The note a reply hangs off, for a caller who may see it. A note the caller
 * can't see reads as missing, the same way the notes route treats it.
 */
async function loadVisibleNote(
  db: Db,
  noteId: string,
  gate: AdminGate
): Promise<ShiftNoteRow | Response> {
  const { data, error } = await db.from('shift_notes').select('*').eq('id', noteId).maybeSingle();
  if (error) return dbError(error);
  const note = (data as ShiftNoteRow) ?? null;
  if (!note || !canSeeNote(note, viewerOf(gate))) return json({ error: 'Note not found' }, 404);
  return note;
}

/**
 * The reply `id` for a caller about to change it: 404 unless its note and
 * the reply itself are visible to them, 403 unless they may touch it.
 */
async function loadOwnReply(
  db: Db,
  id: string,
  gate: AdminGate
): Promise<ShiftNoteReplyRow | Response> {
  const { data, error } = await db
    .from('shift_note_replies')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) return dbError(error);
  const reply = (data as ShiftNoteReplyRow) ?? null;
  if (!reply) return json({ error: 'Reply not found' }, 404);
  const note = await loadVisibleNote(db, reply.note_id, gate);
  if (note instanceof Response) return json({ error: 'Reply not found' }, 404);
  const viewer = viewerOf(gate);
  if (!canSeeReply(reply, viewer)) return json({ error: 'Reply not found' }, 404);
  if (reply.kind !== 'comment') {
    return json({ error: "A note's history can't be edited or deleted" }, 403);
  }
  if (!canTouchReply(reply, viewer)) {
    return json({ error: "Only the reply's author or an admin can change it" }, 403);
  }
  return reply;
}

/**
 * The thread changed, so the classifier reads the note and its replies again
 * after the response: its signals, and the status they lead to while no admin
 * has set one, follow the whole conversation. Skipped when nothing it reads
 * changed.
 */
function reclassifyNote(db: Db, noteId: string): void {
  waitUntil(
    noteTextAfterReply(db, noteId).then((text) => {
      if (text !== null) scheduleClassification('shift_note', noteId, text);
    })
  );
}

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, SHIFT_NOTES_HREF);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const noteId = url.searchParams.get('noteId') ?? '';
  if (!isUuid(noteId)) return json({ error: 'noteId must be a UUID' }, 400);

  const note = await loadVisibleNote(db, noteId, gate);
  if (note instanceof Response) return note;

  const { data, error } = await db
    .from('shift_note_replies')
    .select('*')
    .eq('note_id', noteId)
    .order('created_at', { ascending: true });
  if (error) return dbError(error);

  const viewer = viewerOf(gate);
  const replies = ((data ?? []) as ShiftNoteReplyRow[]).filter((r) => canSeeReply(r, viewer));
  return json({ note, replies, people: await peopleFor(...replies) });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ctx = await beginMutation(cookies, request, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db, email, body } = ctx;

  const noteId = typeof body.noteId === 'string' ? body.noteId : '';
  if (!isUuid(noteId)) return json({ error: 'noteId must be a UUID' }, 400);
  const replyBody = normalizeReplyBody(body.body);
  if (!replyBody) return json({ error: 'body must be non-empty text' }, 400);
  if (body.isPrivate !== undefined && typeof body.isPrivate !== 'boolean') {
    return json({ error: 'isPrivate must be a boolean' }, 400);
  }

  const note = await loadVisibleNote(db, noteId, gate);
  if (note instanceof Response) return note;
  const viewer = viewerOf(gate);
  // Anyone who can see a note may reply, and loadVisibleNote already
  // 404'd the rest; the rule is re-asked here so it lives in one place.
  if (!canReply(note, viewer)) {
    return json({ error: "You can't reply to this note" }, 403);
  }

  // Only an admin can keep a reply among the admins.
  const isPrivate = viewer.isAdmin && body.isPrivate === true;

  const { data, error } = await db
    .from('shift_note_replies')
    .insert({ note_id: noteId, body: replyBody, author_email: email, is_private: isPrivate })
    .select('*')
    .single();
  if (error) return dbError(error);

  const reply = data as ShiftNoteReplyRow;
  await notifyShiftNoteReply(db, note, reply);
  waitUntil(maybeSuggestAfterReply(db, 'shift_note', noteId));
  reclassifyNote(db, noteId);
  return json({ reply, people: await peopleFor(reply) }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ctx = await beginMutation(cookies, request, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db, email, body } = ctx;

  const id = typeof body.id === 'string' ? body.id : '';
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);

  const patch: Partial<Pick<ShiftNoteReplyRow, 'body' | 'is_private' | 'updated_by'>> = {};
  if (body.body !== undefined) {
    const replyBody = normalizeReplyBody(body.body);
    if (!replyBody) return json({ error: 'body must be non-empty text' }, 400);
    patch.body = replyBody;
  }
  if (body.isPrivate !== undefined) {
    if (typeof body.isPrivate !== 'boolean')
      return json({ error: 'isPrivate must be a boolean' }, 400);
    if (!gate.access.isAdmin) return json({ error: 'Only admins can make a reply private' }, 403);
    patch.is_private = body.isPrivate;
  }
  if (patch.body === undefined && patch.is_private === undefined) {
    return json({ error: 'Nothing to update' }, 400);
  }
  patch.updated_by = email;

  const existing = await loadOwnReply(db, id, gate);
  if (existing instanceof Response) return existing;

  const { data, error } = await db
    .from('shift_note_replies')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();
  if (error) return dbError(error);

  const reply = data as ShiftNoteReplyRow;
  // Anyone the new text @-mentions for the first time hears about it.
  if (patch.body !== undefined && patch.body !== existing.body) {
    const note = await loadVisibleNote(db, reply.note_id, gate);
    if (!(note instanceof Response)) {
      await notifyShiftNoteReplyEdited(db, note, reply, existing.body, email);
    }
    waitUntil(maybeSuggestAfterReply(db, 'shift_note', reply.note_id));
    reclassifyNote(db, reply.note_id);
  }
  return json({ reply, people: await peopleFor(reply) });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const gate = await requirePage(cookies, SHIFT_NOTES_HREF);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const id = url.searchParams.get('id') ?? '';
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);

  const existing = await loadOwnReply(db, id, gate);
  if (existing instanceof Response) return existing;

  const { error } = await db.from('shift_note_replies').delete().eq('id', id);
  if (error) return dbError(error);
  reclassifyNote(db, existing.note_id);

  return json({ ok: true });
};
