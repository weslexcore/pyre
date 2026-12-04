// Shift notes: the running log behind /admin/shift-notes where whoever worked
// a shift writes down how it went. Everyone who can see the page — admins,
// everyone active on the roster (implicit grant in lib/auth/access), and
// anyone granted the page from /admin/users — may add notes. A note is shared
// with everyone who holds the page unless its writer marks it admin-only, in
// which case only the admins and the author see it; editing, deleting, and
// switching that visibility are the author's and the admins'
// (lib/shift-notes/access). Author identity always comes from the session,
// never the request body.
//
// Each note carries a triage status (open / todo / resolved) that admins set
// — or the classifier, on a note no admin has triaged yet, by whether it
// found anything actionable (lib/shift-notes/triage) — and an activity thread (shift_note_replies): comments, in which admins
// respond and the author replies back (shift-note-replies.ts), and an event
// for every action on the note — each status change and edit made here, and
// each answer the classifier gives (lib/classify) — so the note's history reads in order
// rather than as the latest stamp. GET returns the entries the viewer may
// read (private comments and the classifier's answers stay with the admins).
//
// Photos/video backing a note are handled by shift-note-media.ts; GET here
// returns each note's attachment rows so the log renders in one request. The
// composer uploads files eagerly (staged rows with a null note_id, see the
// media route); POST claims them by id once the note exists, and GET sweeps
// staged rows nobody claimed within a day.
//
// Every new note, and every edit that changes a note's text, is classified
// (lib/classify, which picks the model), reporting what the note asks of the
// team — actions, questions, updates, feedback, safety concerns. That runs
// in the background after the response goes out, so saving a note never waits
// on it. Admins, who triage the log, get the signals with each note (and a
// pending marker right after a write); authors never do.
//
//   GET                          → { notes, attachments, replies, reactions, people, viewer, scope,
//                                    classifications (admins) }
//   POST   { body, adminOnly?, attachmentIds?, noteDate? } (noteDate defaults to today, ET) → { note, attachments, people, classification? }
//   PATCH  { id, noteDate?, body?, adminOnly?, status? } → { note, activity, people, classification? }
//   DELETE ?id=<uuid>            → { ok: true }

import { todayEastern } from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import { type AdminGate, assertSameOrigin, requirePage } from '@/lib/auth/admin';
import { scheduleClassification } from '@/lib/classify/dispatch';
import { loadClassifications, pendingView } from '@/lib/classify/request';
import type { ClassificationView } from '@/lib/classify/view';
import {
  getDb,
  type ShiftNoteAttachmentRow,
  type ShiftNoteReplyRow,
  type ShiftNoteRow,
} from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { dbError, isUuid, json } from '@/lib/http/route';
import { mentionedAddresses } from '@/lib/mentions';
import { deleteBySource } from '@/lib/notifications/notify';
import { notifyShiftNoteMentions, notifyShiftNoteStatus } from '@/lib/notifications/shift-notes';
import {
  canEditNote,
  canSeeNote,
  canSeeReply,
  canSetStatus,
  isShiftNoteStatus,
  SHIFT_NOTE_STATUSES,
  visibleNotesFilter,
} from '@/lib/shift-notes/access';
import { recordEdit, recordStatusChange } from '@/lib/shift-notes/activity';
import { MAX_ATTACHMENTS_PER_NOTE } from '@/lib/shift-notes/media';
import type { ShiftNoteReactionRow } from '@/lib/shift-notes/reactions';
import { isNoteDate, normalizeBody } from '@/lib/shift-notes/validate';
import { getPeopleNames } from '@/lib/sops/people';
import { suggestionsEnabled } from '@/lib/suggestions/eligibility';
import { suggestionNoticeSource } from '@/lib/suggestions/notify';

// The log is young and notes are short; a cap this size is years of shifts.
// Revisit with paging if the page ever feels heavy.
const LIST_LIMIT = 500;

// Staged uploads nobody claimed within a day are abandoned composer sessions.
const STAGED_TTL_MS = 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 50;

/**
 * Best-effort cleanup of abandoned staged uploads (any uploader): objects
 * first, rows second, so a failure never strands an unreachable object with
 * no row pointing at it. Runs on every log load; errors are logged and
 * swallowed — the log must render regardless.
 */
async function sweepStagedAttachments(db: NonNullable<ReturnType<typeof getDb>>): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - STAGED_TTL_MS).toISOString();
    const { data, error } = await db
      .from('shift_note_attachments')
      .select('id, storage_path')
      .is('note_id', null)
      .lt('created_at', cutoff)
      .limit(SWEEP_BATCH);
    if (error || !data || data.length === 0) {
      if (error) console.error('[shift-notes] staged sweep query failed:', error.message);
      return;
    }
    const stale = data as { id: string; storage_path: string }[];
    const { error: storageError } = await db.storage
      .from('shift-note-media')
      .remove(stale.map((row) => row.storage_path));
    if (storageError) {
      console.error('[shift-notes] staged sweep storage remove failed:', storageError.message);
      return;
    }
    const { error: deleteError } = await db
      .from('shift_note_attachments')
      .delete()
      .in(
        'id',
        stale.map((row) => row.id)
      );
    if (deleteError) {
      console.error('[shift-notes] staged sweep row delete failed:', deleteError.message);
    }
  } catch (e) {
    console.error('[shift-notes] staged sweep failed:', e);
  }
}

/**
 * The name directory for everyone a set of notes (and their replies) names:
 * who wrote, edited, and triaged them, and whoever their text @-mentions.
 */
function peopleFor(
  notes: ShiftNoteRow[],
  replies: ShiftNoteReplyRow[] = [],
  reactions: ShiftNoteReactionRow[] = []
) {
  return getPeopleNames([
    ...reactions.map((r) => r.author_email),
    ...notes.flatMap((n) => [
      n.author_email,
      n.updated_by ?? '',
      n.status_by ?? '',
      ...mentionedAddresses(n.body),
    ]),
    ...replies.flatMap((r) => [
      r.author_email ?? '',
      r.updated_by ?? '',
      r.data?.requested_by ?? '',
      ...mentionedAddresses(r.body),
    ]),
  ]);
}

/**
 * Queue a classification of the note's current text for after the response
 * (skipped in the background when that text is already classified). Admins
 * get a pending marker to render until their page's poll picks up the
 * result; everyone else gets nothing, since signals are triage material.
 */
function classifyNote(
  note: ShiftNoteRow,
  gate: AdminGate
): { classification?: ClassificationView } {
  scheduleClassification('shift_note', note.id, note.body);
  return gate.access.isAdmin ? { classification: pendingView() } : {};
}

/** The viewer this gate represents, in the shape the access rule reads. */
function viewerOf(gate: AdminGate) {
  return { email: normalizeEmail(gate.user.email), isAdmin: gate.access.isAdmin };
}

/**
 * Load the note `id` for a caller who is about to change it. A note the
 * caller can't see comes back the same way a nonexistent one does — a 403
 * there would confirm an admin-only note exists. One they can see but didn't
 * write (a shared note, for a non-admin) is a 403.
 */
async function loadEditableNote(
  db: NonNullable<ReturnType<typeof getDb>>,
  id: string,
  gate: AdminGate
): Promise<ShiftNoteRow | Response> {
  const { data, error } = await db.from('shift_notes').select('*').eq('id', id).maybeSingle();
  if (error) return dbError(error);

  const note = (data as ShiftNoteRow) ?? null;
  const viewer = viewerOf(gate);
  if (!note || !canSeeNote(note, viewer)) return json({ error: 'Note not found' }, 404);
  if (!canEditNote(note, viewer)) {
    return json({ error: "Only the note's author or an admin can change it" }, 403);
  }
  return note;
}

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, SHIFT_NOTES_HREF);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const viewer = viewerOf(gate);

  let query = db
    .from('shift_notes')
    .select('*')
    // Newest post first: a note is dated by when it was written.
    .order('created_at', { ascending: false })
    .limit(LIST_LIMIT);

  // Admins read the whole log; everyone else reads the shared notes plus
  // their own admin-only ones.
  if (!viewer.isAdmin) query = query.or(visibleNotesFilter(viewer.email));

  // The sweep only touches staged (note-less) attachment rows, which the
  // list below never reads, so it runs beside the list query rather than
  // ahead of it. Awaited, not fire-and-forget — a serverless runtime may
  // freeze the instance the moment the response goes out.
  const [{ data, error }] = await Promise.all([query, sweepStagedAttachments(db)]);
  if (error) return dbError(error);

  // The filter above is the query; this is the rule, so the two can't drift.
  const notes = ((data ?? []) as ShiftNoteRow[]).filter((note) => canSeeNote(note, viewer));
  const noteIds = notes.map((n) => n.id);

  // Each note's media and each note's thread are independent of each other,
  // so they are read together.
  const [attachRes, replyRes, reactionRes] = await Promise.all([
    notes.length > 0
      ? db
          .from('shift_note_attachments')
          .select('*')
          .in('note_id', noteIds)
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    notes.length > 0
      ? db
          .from('shift_note_replies')
          .select('*')
          .in('note_id', noteIds)
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    notes.length > 0
      ? db
          .from('shift_note_reactions')
          .select('*')
          .in('note_id', noteIds)
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (attachRes.error) return dbError(attachRes.error);
  if (replyRes.error) return dbError(replyRes.error);
  if (reactionRes.error) return dbError(reactionRes.error);

  // Each note's media, keyed by note id, in upload order.
  const attachments: Record<string, ShiftNoteAttachmentRow[]> = {};
  for (const row of (attachRes.data ?? []) as ShiftNoteAttachmentRow[]) {
    if (!row.note_id) continue; // staged rows never match the .in() filter
    const group = attachments[row.note_id];
    if (group) group.push(row);
    else attachments[row.note_id] = [row];
  }

  // Each note's thread, keyed by note id, in writing order — minus the
  // admin-private replies when the viewer isn't one.
  const replies: Record<string, ShiftNoteReplyRow[]> = {};
  const visibleReplies: ShiftNoteReplyRow[] = [];
  for (const row of (replyRes.data ?? []) as ShiftNoteReplyRow[]) {
    if (!canSeeReply(row, viewer)) continue;
    visibleReplies.push(row);
    const group = replies[row.note_id];
    if (group) group.push(row);
    else replies[row.note_id] = [row];
  }

  // Emoji reactions, keyed by note id: the note's own and those on the
  // comments the viewer can see (a private comment's stay with the admins).
  const visibleReplyIds = new Set(visibleReplies.map((r) => r.id));
  const reactions: Record<string, ShiftNoteReactionRow[]> = {};
  for (const row of (reactionRes.data ?? []) as ShiftNoteReactionRow[]) {
    if (row.reply_id !== null && !visibleReplyIds.has(row.reply_id)) continue;
    const group = reactions[row.note_id];
    if (group) group.push(row);
    else reactions[row.note_id] = [row];
  }

  // The names, the classifier's findings, and the settings switch: again
  // independent, again together.
  const [people, classifications, suggestions] = await Promise.all([
    peopleFor(notes, visibleReplies, Object.values(reactions).flat()),
    viewer.isAdmin ? loadClassifications(db, 'shift_note', noteIds) : Promise.resolve(null),
    viewer.isAdmin ? suggestionsEnabled() : Promise.resolve(false),
  ]);

  return json({
    notes,
    attachments,
    replies,
    reactions,
    people,
    // What the classifier found in each note, keyed by note id — admins only.
    ...(viewer.isAdmin
      ? {
          classifications,
          // Whether the AI button also asks for suggestions (the settings page's switch).
          suggestionsEnabled: suggestions,
        }
      : {}),
    // So the island knows whether it is showing the whole log or the shared
    // one, and which notes to offer edit/delete on. Both are UX only — every
    // read and every mutation re-checks the same rules here.
    viewer,
    scope: viewer.isAdmin ? 'all' : 'shared',
  });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await requirePage(cookies, SHIFT_NOTES_HREF);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415);
  }

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'Session has no email' }, 400);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  // A note is about the shift it was posted from: its date is the day it was
  // written (America/New_York). The composer no longer asks; a caller may
  // still send one.
  if (body.noteDate !== undefined && !isNoteDate(body.noteDate)) {
    return json({ error: 'noteDate must be a YYYY-MM-DD date' }, 400);
  }
  const noteDate = body.noteDate === undefined ? todayEastern() : (body.noteDate as string);
  const noteBody = normalizeBody(body.body);
  if (!noteBody) return json({ error: 'body must be non-empty text' }, 400);
  // Shared unless the writer asks for admins only.
  if (body.adminOnly !== undefined && typeof body.adminOnly !== 'boolean') {
    return json({ error: 'adminOnly must be a boolean' }, 400);
  }
  const adminOnly = body.adminOnly === true;

  // Staged uploads (media route, null note_id) this note should claim.
  let attachmentIds: string[] = [];
  if (body.attachmentIds !== undefined) {
    if (
      !Array.isArray(body.attachmentIds) ||
      body.attachmentIds.some((id) => typeof id !== 'string' || !isUuid(id))
    ) {
      return json({ error: 'attachmentIds must be an array of UUIDs' }, 400);
    }
    attachmentIds = [...new Set(body.attachmentIds as string[])];
    if (attachmentIds.length > MAX_ATTACHMENTS_PER_NOTE) {
      return json(
        { error: `A note can hold ${MAX_ATTACHMENTS_PER_NOTE} attachments at most` },
        400
      );
    }
  }

  const { data, error } = await db
    .from('shift_notes')
    .insert({
      note_date: noteDate,
      body: noteBody,
      author_email: email,
      admin_only: adminOnly,
    })
    .select('*')
    .single();
  if (error) return dbError(error);

  const note = data as ShiftNoteRow;

  // Claim in one guarded update: only rows that are still staged and were
  // uploaded by this same person. Anything else — already claimed, swept,
  // someone else's id — is skipped rather than failing the POST; the note
  // and its text are safe either way, and the client compares what came
  // back against what it sent.
  let claimed: ShiftNoteAttachmentRow[] = [];
  if (attachmentIds.length > 0) {
    const { data: rows, error: claimError } = await db
      .from('shift_note_attachments')
      .update({ note_id: note.id })
      .in('id', attachmentIds)
      .is('note_id', null)
      .eq('uploaded_by', email)
      .select('*');
    if (claimError) {
      console.error('[shift-notes] attachment claim failed:', claimError.message);
    } else {
      // Same upload order the log renders in.
      claimed = ((rows ?? []) as ShiftNoteAttachmentRow[]).sort((a, b) =>
        a.created_at.localeCompare(b.created_at)
      );
    }
  }

  // Whoever the note @-mentions hears about it; nobody else is pushed a new note.
  await notifyShiftNoteMentions(db, note, email);

  return json(
    {
      note,
      attachments: claimed,
      people: await peopleFor([note]),
      ...classifyNote(note, gate),
    },
    201
  );
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const gate = await requirePage(cookies, SHIFT_NOTES_HREF);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415);
  }

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'Session has no email' }, 400);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const id = typeof body.id === 'string' ? body.id : '';
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);

  const patch: Partial<
    Pick<
      ShiftNoteRow,
      'note_date' | 'body' | 'admin_only' | 'updated_by' | 'status' | 'status_by' | 'status_at'
    >
  > = {};
  if (body.noteDate !== undefined) {
    if (!isNoteDate(body.noteDate)) {
      return json({ error: 'noteDate must be a YYYY-MM-DD date' }, 400);
    }
    patch.note_date = body.noteDate;
  }
  if (body.body !== undefined) {
    const noteBody = normalizeBody(body.body);
    if (!noteBody) return json({ error: 'body must be non-empty text' }, 400);
    patch.body = noteBody;
  }
  if (body.adminOnly !== undefined) {
    if (typeof body.adminOnly !== 'boolean') {
      return json({ error: 'adminOnly must be a boolean' }, 400);
    }
    patch.admin_only = body.adminOnly;
  }
  // A status flip is triage, not an edit: it records who triaged and when,
  // and leaves the note's own edit attribution alone.
  if (body.status !== undefined) {
    if (!canSetStatus(viewerOf(gate))) {
      return json({ error: "Only admins can change a note's status" }, 403);
    }
    if (!isShiftNoteStatus(body.status)) {
      return json({ error: `status must be one of ${SHIFT_NOTE_STATUSES.join(', ')}` }, 400);
    }
    patch.status = body.status;
  }
  // Whether this PATCH touches the note itself (its edit attribution and history).
  const edits = () =>
    patch.note_date !== undefined || patch.body !== undefined || patch.admin_only !== undefined;
  if (!edits() && patch.status === undefined) {
    return json({ error: 'Nothing to update' }, 400);
  }

  const existing = await loadEditableNote(db, id, gate);
  if (existing instanceof Response) return existing;

  // Flipping visibility to where it already is changes nothing.
  if (patch.admin_only === existing.admin_only) delete patch.admin_only;
  if (patch.status === existing.status) delete patch.status;
  if (!edits() && patch.status === undefined) {
    return json({ note: existing, activity: [], people: await peopleFor([existing]) });
  }
  if (edits()) patch.updated_by = email;
  if (patch.status !== undefined) {
    patch.status_by = email;
    patch.status_at = new Date().toISOString();
  }

  const { data, error } = await db
    .from('shift_notes')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();
  if (error) return dbError(error);

  const note = data as ShiftNoteRow;

  // Every action lands in the note's activity, in the order it happened.
  const activity: ShiftNoteReplyRow[] = [];
  // An edit keeps the old and new text/date/visibility, so no version of a note is lost.
  const edit = await recordEdit(db, existing, note, email);
  if (edit) activity.push(edit);
  if (patch.status !== undefined) {
    const entry = await recordStatusChange(db, note.id, existing.status, patch.status, email);
    if (entry) activity.push(entry);
  }

  // Triage is news to the author; an edit of their own text is not — except
  // to anyone the new text @-mentions for the first time.
  if (patch.status !== undefined) await notifyShiftNoteStatus(db, note, patch.status, email);
  if (patch.body !== undefined) await notifyShiftNoteMentions(db, note, email, existing.body);
  // New text gets read again; a date or status change leaves it alone.
  const classified = patch.body !== undefined ? classifyNote(note, gate) : {};
  return json({ note, activity, people: await peopleFor([note], activity), ...classified });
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

  const existing = await loadEditableNote(db, id, gate);
  if (existing instanceof Response) return existing;

  // Deleting the note cascades its attachment rows, but the objects in the
  // bucket only go away if we remove them ourselves. Best-effort: a stranded
  // object is unreachable (nothing signs URLs for it) and costs pennies,
  // while failing the whole delete over storage would strand the note.
  const { data: media } = await db
    .from('shift_note_attachments')
    .select('storage_path')
    .eq('note_id', id);
  const paths = ((media ?? []) as { storage_path: string }[]).map((m) => m.storage_path);
  if (paths.length > 0) {
    const { error: storageError } = await db.storage.from('shift-note-media').remove(paths);
    if (storageError) {
      console.error('[shift-notes] media cleanup failed:', storageError.message);
    }
  }

  const { error } = await db.from('shift_notes').delete().eq('id', id);
  if (error) return dbError(error);

  // Its undecided agent suggestions went with it (a trigger); the admins'
  // bell rows about them would point at nothing.
  const notice = suggestionNoticeSource('shift_note', id);
  await deleteBySource(db, notice.type, notice.id);

  return json({ ok: true });
};
