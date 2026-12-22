// Emoji reactions on shift notes and their comments (lib/shift-notes/reactions).
// One call toggles: pressing an emoji you haven't used on that note or
// comment adds it, pressing it again takes it back. Whoever can see the note
// (and the comment) may react; a note or comment the caller can't see reads
// as missing, the same way the notes route treats it. Who reacted always
// comes from the session. The log reads reactions with the notes
// (GET /api/admin/shift-notes); the answer here is the target's reactions as
// they now stand, so the island can settle its optimistic draw.
//
//   POST { noteId, replyId?, emoji } → { reactions, people }

import type { APIRoute } from 'astro';
import { SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import type { ShiftNoteReplyRow, ShiftNoteRow } from '@/lib/db';
import { beginMutation, dbError, isUniqueViolation, isUuid, json } from '@/lib/http/route';
import { canSeeNote } from '@/lib/shift-notes/access';
import {
  canReact,
  isReactionEmoji,
  REACTION_EMOJI,
  type ShiftNoteReactionRow,
} from '@/lib/shift-notes/reactions';
import { getPeopleShortNames } from '@/lib/sops/people';

export const POST: APIRoute = async ({ cookies, request }) => {
  const ctx = await beginMutation(cookies, request, SHIFT_NOTES_HREF);
  if (ctx instanceof Response) return ctx;
  const { gate, db, email, body } = ctx;
  const viewer = { email, isAdmin: gate.access.isAdmin };

  if (!isUuid(body.noteId)) return json({ error: 'noteId must be a UUID' }, 400);
  const noteId = body.noteId;
  if (body.replyId !== undefined && body.replyId !== null && !isUuid(body.replyId)) {
    return json({ error: 'replyId must be a UUID' }, 400);
  }
  const replyId = typeof body.replyId === 'string' ? body.replyId : null;
  if (!isReactionEmoji(body.emoji)) {
    return json({ error: `emoji must be one of ${REACTION_EMOJI.join(' ')}` }, 400);
  }
  const emoji = body.emoji;

  const { data: noteData, error: noteError } = await db
    .from('shift_notes')
    .select('id, author_email, admin_only')
    .eq('id', noteId)
    .maybeSingle();
  if (noteError) return dbError(noteError);
  const note = noteData as Pick<ShiftNoteRow, 'id' | 'author_email' | 'admin_only'> | null;
  if (!note || !canSeeNote(note, viewer)) return json({ error: 'Note not found' }, 404);

  type ReplyFields = Pick<
    ShiftNoteReplyRow,
    'id' | 'note_id' | 'kind' | 'author_email' | 'is_private'
  >;
  let reply: ReplyFields | null = null;
  if (replyId) {
    const { data, error } = await db
      .from('shift_note_replies')
      .select('id, note_id, kind, author_email, is_private')
      .eq('id', replyId)
      .maybeSingle();
    if (error) return dbError(error);
    const row = data as ReplyFields | null;
    if (!row || row.note_id !== noteId) return json({ error: 'Reply not found' }, 404);
    reply = row;
  }
  if (!canReact(note, reply, viewer)) {
    // Seen but not reactable: a history event. Unseen was a 404 above, or here.
    return reply && reply.kind !== 'comment'
      ? json({ error: "A note's history takes no reactions" }, 403)
      : json({ error: reply ? 'Reply not found' : 'Note not found' }, 404);
  }

  // Toggle: take the viewer's off if it is there, else put it on.
  let remove = db
    .from('shift_note_reactions')
    .delete()
    .eq('note_id', noteId)
    .eq('emoji', emoji)
    .eq('author_email', email);
  remove = replyId ? remove.eq('reply_id', replyId) : remove.is('reply_id', null);
  const { data: removed, error: removeError } = await remove.select('id');
  if (removeError) return dbError(removeError);

  if ((removed ?? []).length === 0) {
    const { error } = await db
      .from('shift_note_reactions')
      .insert({ note_id: noteId, reply_id: replyId, emoji, author_email: email });
    // A double press that raced itself: the reaction is there, which is what was asked.
    if (error && !isUniqueViolation(error)) return dbError(error);
  }

  let current = db
    .from('shift_note_reactions')
    .select('*')
    .eq('note_id', noteId)
    .order('created_at', { ascending: true });
  current = replyId ? current.eq('reply_id', replyId) : current.is('reply_id', null);
  const { data, error } = await current;
  if (error) return dbError(error);
  const reactions = (data ?? []) as ShiftNoteReactionRow[];
  return json({
    reactions,
    people: await getPeopleShortNames(reactions.map((r) => r.author_email)),
  });
};
