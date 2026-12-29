// One stored file Pyre Agent may look at (op 'media'), on behalf of the
// person in the conversation: a photo, video or document on a shift note, a
// lost and found item or a task, or an image or video in the SOP library.
// The agent finds them with find_photos and get_shift_notes, which give each
// file's mediaId; this read checks the person may see what the file is
// attached to — the same rules as the photos read (./photos) and the
// dashboard's own media routes — and answers with what it is plus a signed
// address that lasts two minutes. pyre-agents fetches the bytes straight
// away and turns them into something its model can take in (apps/agents
// agent/lib/media/look.ts); the address is never shown to the model.
//
// Incident files are never reachable here, as with photos. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import { canViewBoard } from '@/lib/boards/access';
import { BOARD_MEDIA_BUCKET } from '@/lib/boards/card-media';
import { isUuid } from '@/lib/http/json';
import { LOST_FOUND_BUCKET } from '@/lib/lost-found/media';
import { canSeeNote } from '@/lib/shift-notes/access';
import { SOP_MEDIA_BUCKET } from '@/lib/sops/media';
import { cardHref } from '@/lib/suggestions/types';
import { easternStamp, lostFoundItemUrl, scrub } from './lost-found';
import { PHOTO_SOURCES, type PhotoSource, photoSources } from './photos';
import type { AgentRead, AgentReader, ReadError } from './types';

const SHIFT_NOTE_BUCKET = 'shift-note-media';
/** Long enough for pyre-agents to fetch the file right after this read. */
export const MEDIA_LINK_TTL_SECONDS = 120;

interface StoredFile {
  id: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: string;
  created_at: string;
}

const FILE_COLUMNS = 'id, storage_path, file_name, mime_type, size_bytes, kind, created_at';

/** What the person may see of one file, before it is signed. */
interface Found {
  file: StoredFile;
  bucket: string;
  /** What it is attached to, in words. */
  about: string;
  /** The page it lives on. */
  url: string;
}

const NOT_FOUND: ReadError = { error: 'No such file, or not one this person can see', status: 404 };

async function one<T>(db: SupabaseClient, table: string, columns: string, id: string) {
  const { data, error } = await db.from(table).select(columns).eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as T | null) ?? null;
}

async function noteFile(db: SupabaseClient, reader: AgentReader, id: string) {
  const file = await one<StoredFile & { note_id: string | null }>(
    db,
    'shift_note_attachments',
    `${FILE_COLUMNS}, note_id`,
    id
  );
  // A staged upload belongs to no note yet: nobody's to look at.
  if (!file?.note_id) return null;
  const note = await one<{
    id: string;
    note_date: string;
    body: string;
    author_email: string;
    admin_only: boolean;
  }>(db, 'shift_notes', 'id, note_date, body, author_email, admin_only', file.note_id);
  if (!note || !canSeeNote(note, { email: reader.email, isAdmin: reader.access.isAdmin })) {
    return null;
  }
  const excerpt = scrub(note.body.replace(/\s+/g, ' '), 160);
  return {
    file,
    bucket: SHIFT_NOTE_BUCKET,
    about: `the shift note of ${note.note_date}${excerpt ? `: "${excerpt}"` : ''}`,
    url: `${SHIFT_NOTES_HREF}#note-${note.id}`,
  };
}

async function lostFoundFile(db: SupabaseClient, id: string) {
  const file = await one<StoredFile & { item_id: string }>(
    db,
    'lost_found_attachments',
    `${FILE_COLUMNS}, item_id`,
    id
  );
  if (!file) return null;
  const item = await one<{ id: string; title: string; reference: string }>(
    db,
    'lost_found_items',
    'id, title, reference',
    file.item_id
  );
  if (!item) return null;
  return {
    file,
    bucket: LOST_FOUND_BUCKET,
    about: `the lost and found item ${scrub(item.title, 100) ?? 'Item'} (${item.reference})`,
    url: lostFoundItemUrl(item.id),
  };
}

async function taskFile(db: SupabaseClient, reader: AgentReader, id: string) {
  const file = await one<StoredFile & { card_id: string | null }>(
    db,
    'board_attachments',
    `${FILE_COLUMNS}, card_id`,
    id
  );
  if (!file?.card_id) return null;
  const card = await one<{ id: string; title: string; board_id: string }>(
    db,
    'board_cards',
    'id, title, board_id',
    file.card_id
  );
  const board =
    card &&
    (await one<{ id: string; slug: string; name: string }>(
      db,
      'boards',
      'id, slug, name',
      card.board_id
    ));
  if (!card || !board || !canViewBoard(reader.access, board.slug)) return null;
  return {
    file,
    bucket: BOARD_MEDIA_BUCKET,
    about: `the task "${scrub(card.title, 100) ?? 'Task'}" on ${board.name}`,
    url: cardHref(board.slug, card.id),
  };
}

async function sopFile(db: SupabaseClient, id: string) {
  const row = await one<StoredFile & { title: string; status: string }>(
    db,
    'sop_media',
    'id, storage_path, file_name, mime_type, size_bytes, kind, created_at, title, status',
    id
  );
  if (row?.status !== 'ready') return null;
  return {
    file: row,
    bucket: SOP_MEDIA_BUCKET,
    about: `the SOP library (${scrub(row.title, 100) ?? row.file_name})`,
    url: '/admin/sops',
  };
}

export async function mediaForAgent(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const source = (PHOTO_SOURCES as readonly unknown[]).includes(input.source)
    ? (input.source as PhotoSource)
    : null;
  if (!source) return { error: 'source must be one of sops, shift_notes, lost_found or tasks' };
  if (!isUuid(input.id)) return { error: 'id must be the mediaId of a file' };
  if (!photoSources(reader.access).includes(source)) {
    return {
      error: 'This person does not hold the page that file is on, so it is not theirs to see',
      status: 403,
    };
  }
  const id = input.id;
  const found: Found | null =
    source === 'shift_notes'
      ? await noteFile(db, reader, id)
      : source === 'lost_found'
        ? await lostFoundFile(db, id)
        : source === 'tasks'
          ? await taskFile(db, reader, id)
          : await sopFile(db, id);
  if (!found) return NOT_FOUND;

  const { data, error } = await db.storage
    .from(found.bucket)
    .createSignedUrl(found.file.storage_path, MEDIA_LINK_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    return { error: 'The file could not be opened just now', status: 502 };
  }
  return {
    source,
    mediaId: found.file.id,
    fileName: found.file.file_name,
    mimeType: found.file.mime_type,
    sizeBytes: found.file.size_bytes,
    kind: found.file.kind,
    added: easternStamp(found.file.created_at),
    about: found.about,
    url: found.url,
    signedUrl: data.signedUrl,
  };
}

export const mediaRead: AgentRead = {
  canRead: (access) => photoSources(access).length > 0,
  noAccess: 'This person holds none of the pages that keep files',
  read: mediaForAgent,
};
