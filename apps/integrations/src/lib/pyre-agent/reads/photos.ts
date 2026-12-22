// The photos Pyre Agent can show (op 'photos'), on behalf of the person in
// the conversation: the SOP library's images, and the photos on shift notes,
// lost and found items and tasks. Each comes back as finished markdown
// (`embed`) pointing at the app's own media route, which checks whoever is
// looking on every load. So a photo in a comment or a shared chat shows only
// to people who hold the page it lives on, whoever the agent found it for.
//
// This read applies the same rules up front: a source whose page the person
// lacks is not searched, an admin-only note's photos go to its author and
// the admins, and a task's to those who can open its board. Incident photos
// are left out altogether, as the people in a report are (read_incident).
// Server-only.

import { addDays, easternToUtc } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess, SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import { canViewBoard, canViewBoardsTool } from '@/lib/boards/access';
import { adminAttachmentHref } from '@/lib/boards/files';
import { isUuid } from '@/lib/http/json';
import { canSeeNote } from '@/lib/shift-notes/access';
import { sopMediaSrc } from '@/lib/sops/media';
import { cardHref } from '@/lib/suggestions/types';
import { easternStamp, LOST_FOUND_HREF, lostFoundItemUrl, queryWords, scrub } from './lost-found';
import type { AgentRead, AgentReader, ReadError } from './types';

const SOPS_HREF = '/admin/sops';

export const PHOTO_SOURCES = ['sops', 'shift_notes', 'lost_found', 'tasks'] as const;
export type PhotoSource = (typeof PHOTO_SOURCES)[number];

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 24;
/** Newest photos of each source looked through for a match. */
const SCAN_LIMIT = 300;
/** What every browser draws; an iPhone's HEIC original is not one of them. */
const SHOWN_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export interface FoundPhoto {
  source: PhotoSource;
  /** What it is attached to, or the image's own title. */
  title: string;
  added: string | null;
  /** The page it lives on. */
  url: string;
  embed: string;
  /** The file's own id: look_at_media takes it to see what is in the photo. */
  mediaId: string;
}

interface Candidate extends Omit<FoundPhoto, 'added' | 'embed'> {
  createdAt: string;
  src: string;
  /** Words the query is matched against. */
  text: string;
}

interface Search {
  id: string | null;
  from: string | null;
  to: string | null;
}

/** The sources this person may be shown photos from. */
export function photoSources(access: PageAccess): PhotoSource[] {
  return PHOTO_SOURCES.filter((source) => {
    if (source === 'sops') return canViewPage(access, SOPS_HREF);
    if (source === 'shift_notes') return canViewPage(access, SHIFT_NOTES_HREF);
    if (source === 'lost_found') return canViewPage(access, LOST_FOUND_HREF);
    return canViewBoardsTool(access);
  });
}

/** The markdown that shows a photo; brackets would close its description early. */
export function photoEmbed(title: string, src: string): string {
  const alt = title
    .replace(/[[\]\\\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `![${alt || 'Photo'}](${src})`;
}

type Attachment = { id: string; created_at: string } & Record<string, unknown>;

/** The newest photos of one attachments table, on one parent when `id` is given. */
async function attachments(
  db: SupabaseClient,
  table: string,
  parent: string,
  search: Search
): Promise<Attachment[]> {
  let query = db
    .from(table)
    .select(`id, created_at, ${parent}`)
    .eq('kind', 'photo')
    .in('mime_type', SHOWN_TYPES)
    .not(parent, 'is', null)
    .order('created_at', { ascending: false })
    .limit(SCAN_LIMIT);
  if (search.id) query = query.eq(parent, search.id);
  if (search.from) query = query.gte('created_at', easternToUtc(search.from, '00:00'));
  if (search.to) query = query.lt('created_at', easternToUtc(addDays(search.to, 1), '00:00'));
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Attachment[];
}

async function rowsById<T extends { id: string }>(
  db: SupabaseClient,
  table: string,
  columns: string,
  ids: string[]
): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  const unique = [...new Set(ids)];
  // In pages: the ids travel in the request's address.
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .in('id', unique.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as unknown as T[]) found.set(row.id, row);
  }
  return found;
}

async function sopPhotos(db: SupabaseClient, search: Search): Promise<Candidate[]> {
  // A library image is its own thing: there is no note or item to look under.
  let query = db
    .from('sop_media')
    .select('id, title, file_name, created_at')
    .eq('kind', 'image')
    .eq('status', 'ready')
    .order('created_at', { ascending: false })
    .limit(SCAN_LIMIT);
  if (search.id) query = query.eq('id', search.id);
  if (search.from) query = query.gte('created_at', easternToUtc(search.from, '00:00'));
  if (search.to) query = query.lt('created_at', easternToUtc(addDays(search.to, 1), '00:00'));
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (
    (data ?? []) as { id: string; title: string; file_name: string; created_at: string }[]
  ).map((row) => ({
    source: 'sops',
    mediaId: row.id,
    title: row.title,
    createdAt: row.created_at,
    url: SOPS_HREF,
    src: sopMediaSrc({ kind: 'image', id: row.id }),
    text: `${row.title} ${row.file_name}`,
  }));
}

async function notePhotos(
  db: SupabaseClient,
  reader: AgentReader,
  search: Search
): Promise<Candidate[]> {
  const files = await attachments(db, 'shift_note_attachments', 'note_id', search);
  const notes = await rowsById<{
    id: string;
    note_date: string;
    body: string;
    author_email: string;
    admin_only: boolean;
  }>(
    db,
    'shift_notes',
    'id, note_date, body, author_email, admin_only',
    files.map((file) => String(file.note_id))
  );
  const viewer = { email: reader.email, isAdmin: reader.access.isAdmin };
  return files.flatMap((file) => {
    const note = notes.get(String(file.note_id));
    if (!note || !canSeeNote(note, viewer)) return [];
    const excerpt = scrub(note.body.replace(/\s+/g, ' '), 80);
    return {
      source: 'shift_notes' as const,
      mediaId: file.id,
      title: `Shift note, ${note.note_date}${excerpt ? `: ${excerpt}` : ''}`,
      createdAt: file.created_at,
      url: `${SHIFT_NOTES_HREF}#note-${note.id}`,
      src: `/api/admin/shift-note-media?id=${file.id}`,
      text: note.body,
    };
  });
}

async function lostFoundPhotos(db: SupabaseClient, search: Search): Promise<Candidate[]> {
  const files = await attachments(db, 'lost_found_attachments', 'item_id', search);
  const items = await rowsById<{
    id: string;
    title: string;
    description: string | null;
    reference: string;
  }>(
    db,
    'lost_found_items',
    'id, title, description, reference',
    files.map((file) => String(file.item_id))
  );
  return files.flatMap((file) => {
    const item = items.get(String(file.item_id));
    if (!item) return [];
    return {
      source: 'lost_found' as const,
      mediaId: file.id,
      title: `${scrub(item.title, 100) ?? 'Item'} (${item.reference})`,
      createdAt: file.created_at,
      url: lostFoundItemUrl(item.id),
      src: `/api/admin/lost-found-media?id=${file.id}`,
      text: [item.title, item.description, item.reference].filter(Boolean).join(' '),
    };
  });
}

async function taskPhotos(
  db: SupabaseClient,
  reader: AgentReader,
  search: Search
): Promise<Candidate[]> {
  const files = await attachments(db, 'board_attachments', 'card_id', search);
  const cards = await rowsById<{ id: string; title: string; board_id: string }>(
    db,
    'board_cards',
    'id, title, board_id',
    files.map((file) => String(file.card_id))
  );
  const boards = await rowsById<{ id: string; slug: string; name: string }>(
    db,
    'boards',
    'id, slug, name',
    [...cards.values()].map((card) => card.board_id)
  );
  return files.flatMap((file) => {
    const card = cards.get(String(file.card_id));
    const board = card && boards.get(card.board_id);
    if (!card || !board || !canViewBoard(reader.access, board.slug)) return [];
    return {
      source: 'tasks' as const,
      mediaId: file.id,
      title: `${scrub(card.title, 100) ?? 'Task'} (${board.name})`,
      createdAt: file.created_at,
      url: cardHref(board.slug, card.id),
      src: adminAttachmentHref(file.id),
      text: `${card.title} ${board.name}`,
    };
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (value: unknown): string | null =>
  typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value))
    ? value
    : null;

export async function photosForAgent(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const held = photoSources(reader.access);
  const asked = (PHOTO_SOURCES as readonly unknown[]).includes(input.source)
    ? (input.source as PhotoSource)
    : null;
  if (asked && !held.includes(asked)) {
    return {
      error:
        'This person does not hold the page those photos are on, so they are not theirs to see',
      status: 403,
    };
  }
  const id = isUuid(input.id) ? input.id : null;
  if (id && !asked) {
    return { error: 'id needs a source: sops, shift_notes, lost_found or tasks' };
  }
  const search: Search = { id, from: dateOf(input.from), to: dateOf(input.to) };
  const limit =
    typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.min(Math.max(Math.trunc(input.limit), 1), MAX_LIMIT)
      : DEFAULT_LIMIT;
  const words = queryWords(input.query);
  const sources = asked ? [asked] : held;

  const found = await Promise.all(
    sources.map((source) => {
      if (source === 'sops') return sopPhotos(db, search);
      if (source === 'shift_notes') return notePhotos(db, reader, search);
      if (source === 'lost_found') return lostFoundPhotos(db, search);
      return taskPhotos(db, reader, search);
    })
  );
  const matched = found
    .flat()
    .filter((photo) => {
      const text = photo.text.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const photos = matched.slice(0, limit).map<FoundPhoto>((photo) => ({
    source: photo.source,
    title: photo.title,
    added: easternStamp(photo.createdAt),
    url: photo.url,
    embed: photoEmbed(photo.title, photo.src),
    mediaId: photo.mediaId,
  }));
  return {
    searched: sources,
    count: photos.length,
    photos,
    ...(matched.length > photos.length
      ? { note: `${matched.length} photos match; narrow by words or dates, or raise limit.` }
      : {}),
  };
}

export const photosRead: AgentRead = {
  canRead: (access) => photoSources(access).length > 0,
  noAccess: 'This person holds none of the pages that keep photos',
  read: photosForAgent,
};
