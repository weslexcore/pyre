// Templates people make on /admin/email-templates (email_starters): a name and
// a journey/newsletter email to start one from. Choosing one copies its
// content, so nothing made from it changes with it. Server-only.

import { type BlockContent, blockContentSchema } from '@/lib/email/journeys/schema';
import type { Db } from '@/lib/http/route';
import type { StarterDto } from './api-types';

const COLUMNS = 'id, name, content, updated_by, updated_at';
export const STARTER_NAME_MAX = 80;

interface Row {
  id: string;
  name: string;
  content: unknown;
  updated_by: string | null;
  updated_at: string;
}

const blankContent = (): BlockContent => ({
  type: 'blocks',
  subject: 'A note from Pyre',
  preview: '',
  background: 'clouds',
  blocks: [
    { type: 'heading', text: 'Hi {{firstName|there}},' },
    { type: 'paragraph', text: '' },
    { type: 'paragraph', text: 'Wes + Julien' },
  ],
});

function toDto(row: Row): StarterDto {
  const parsed = blockContentSchema.safeParse(row.content);
  return {
    id: row.id,
    name: row.name,
    content: parsed.success ? parsed.data : blankContent(),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

const BAD_NAME = `The name must be 1–${STARTER_NAME_MAX} characters`;

function readName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= STARTER_NAME_MAX ? name : null;
}

const issuesOf = (error: { issues: { message: string }[] }) =>
  error.issues.map((issue) => issue.message).join('; ');

export type StarterResult =
  | { ok: true; starter: StarterDto }
  | { ok: false; status: number; error: string };

/** Every one, newest first. */
export async function listStarters(db: Db): Promise<StarterDto[]> {
  const { data, error } = await db
    .from('email_starters')
    .select(COLUMNS)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Could not read the templates: ${error.message}`);
  return ((data ?? []) as Row[]).map(toDto);
}

export async function getStarter(db: Db, id: string): Promise<StarterDto | null> {
  const { data, error } = await db
    .from('email_starters')
    .select(COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`Could not read the template: ${error.message}`);
  return data ? toDto(data as Row) : null;
}

/** A new one: blank to be written in the editor, or already named and written (Pyre Agent). */
export async function createStarter(
  db: Db,
  input: { name?: unknown; content?: unknown },
  actor: string
): Promise<StarterResult> {
  const name = readName(input.name ?? 'Untitled template');
  if (!name) return { ok: false, status: 400, error: BAD_NAME };
  const content = blockContentSchema.safeParse(input.content ?? blankContent());
  if (!content.success) return { ok: false, status: 400, error: issuesOf(content.error) };
  const { data, error } = await db
    .from('email_starters')
    .insert({
      name,
      content: content.data,
      created_by: actor,
      updated_by: actor,
    })
    .select(COLUMNS)
    .single();
  if (error) return { ok: false, status: 500, error: error.message };
  return { ok: true, starter: toDto(data as Row) };
}

/** Saves over the version the editor opened; 409 if someone saved since. */
export async function saveStarter(
  db: Db,
  id: string,
  input: { name?: unknown; content?: unknown; baseUpdatedAt?: unknown },
  actor: string
): Promise<StarterResult> {
  const name = readName(input.name);
  if (!name) return { ok: false, status: 400, error: BAD_NAME };
  if (typeof input.baseUpdatedAt !== 'string' || Number.isNaN(Date.parse(input.baseUpdatedAt))) {
    return { ok: false, status: 400, error: 'baseUpdatedAt is required' };
  }
  const content = blockContentSchema.safeParse(input.content);
  if (!content.success) return { ok: false, status: 400, error: issuesOf(content.error) };
  const { data, error } = await db
    .from('email_starters')
    .update({ name, content: content.data, updated_by: actor })
    .eq('id', id)
    .eq('updated_at', input.baseUpdatedAt)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, status: 500, error: error.message };
  if (data) return { ok: true, starter: toDto(data as Row) };
  return (await getStarter(db, id))
    ? {
        ok: false,
        status: 409,
        error: 'Someone else saved this template since you opened it. Reload to see their changes.',
      }
    : { ok: false, status: 404, error: 'This template no longer exists.' };
}

/** False when there was nothing to delete. Its place on the page goes with it. */
export async function deleteStarter(db: Db, id: string): Promise<boolean> {
  const { data, error } = await db.from('email_starters').delete().eq('id', id).select('id');
  if (error) throw new Error(`Could not delete the template: ${error.message}`);
  return (data ?? []).length > 0;
}
