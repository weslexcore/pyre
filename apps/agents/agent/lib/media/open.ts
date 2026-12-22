// Opening one stored file for each role that may look at one.
//
// The knowledge assistant opens files as the person in the conversation: the
// integrations app's 'media' read checks they may see what the file is
// attached to and hands back a two-minute signed address (apps/integrations
// lib/pyre-agent/reads/media.ts). The suggester opens only the files on the
// shift note it was started for, straight from storage: its session is
// admin-only work on that one note.
//
// Either way a signed address never reaches the model or the trail: what
// comes back is the file's name and type, what it is attached to, and the
// look (./look).

import { getDb } from '../db';
import type { KnowledgeScope } from '../role';
import { readArea } from '../knowledge/area-reads';
import { siteUrl } from '../knowledge/urls';
import { type Describe, fetchMediaBytes, type Look, lookAt, MEDIA_MAX_BYTES } from './look';

export const MEDIA_SOURCES = ['shift_notes', 'tasks', 'lost_found', 'sops'] as const;
export type MediaSource = (typeof MEDIA_SOURCES)[number];

export interface OpenedMedia {
  mediaId: string;
  fileName: string;
  mimeType: string;
  kind: string;
  about: string;
  url?: string;
  look: Look;
}

const SHIFT_NOTE_BUCKET = 'shift-note-media';

/** One file, as the person in a knowledge conversation may see it. */
export async function lookAtMediaAsPerson(
  scope: KnowledgeScope,
  input: { source: MediaSource; mediaId: string; question?: string },
  signal?: AbortSignal,
  describe?: Describe
): Promise<OpenedMedia | { error: string }> {
  const found = await readArea(scope, 'media', { source: input.source, id: input.mediaId }, signal);
  if (typeof found.error === 'string') return { error: found.error };
  const signedUrl = typeof found.signedUrl === 'string' ? found.signedUrl : '';
  if (!signedUrl) return { error: 'The file could not be opened just now.' };
  const file = {
    fileName: String(found.fileName ?? 'file'),
    mimeType: String(found.mimeType ?? 'application/octet-stream'),
    about: String(found.about ?? 'a Pyre record'),
  };
  if (Number(found.sizeBytes) > MEDIA_MAX_BYTES) {
    return { error: `${file.fileName} is too large to look at.` };
  }
  let bytes: Uint8Array;
  try {
    bytes = await fetchMediaBytes(signedUrl, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return { error: error instanceof Error ? error.message : 'The file could not be fetched.' };
  }
  return {
    mediaId: input.mediaId,
    ...file,
    kind: String(found.kind ?? ''),
    ...(typeof found.url === 'string' ? { url: siteUrl(found.url) } : {}),
    look: await lookAt(file, bytes, { question: input.question, signal, describe }),
  };
}

interface NoteFileRow {
  id: string;
  note_id: string | null;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: string;
}

/** One file on the suggester's own shift note; any other id is refused. */
export async function lookAtNoteAttachment(
  noteId: string,
  input: { attachmentId: string; question?: string },
  signal?: AbortSignal,
  describe?: Describe
): Promise<OpenedMedia | { error: string }> {
  const db = getDb();
  const { data, error } = await db
    .from('shift_note_attachments')
    .select('id, note_id, storage_path, file_name, mime_type, size_bytes, kind')
    .eq('id', input.attachmentId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as NoteFileRow | null;
  if (!row || row.note_id !== noteId) {
    return { error: 'That is not one of the files on this shift note: use an attachmentId from get_suggestion_context.' };
  }
  if (row.size_bytes > MEDIA_MAX_BYTES) return { error: `${row.file_name} is too large to look at.` };
  const { data: note } = await db
    .from('shift_notes')
    .select('note_date')
    .eq('id', noteId)
    .maybeSingle();
  const file = {
    fileName: row.file_name,
    mimeType: row.mime_type,
    about: `the shift note of ${(note as { note_date?: string } | null)?.note_date ?? 'this shift'} you are reading`,
  };
  const { data: blob, error: downloadError } = await db.storage
    .from(SHIFT_NOTE_BUCKET)
    .download(row.storage_path);
  if (downloadError || !blob) return { error: 'The file could not be opened just now.' };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    mediaId: row.id,
    ...file,
    kind: row.kind,
    look: await lookAt(file, bytes, { question: input.question, signal, describe }),
  };
}
