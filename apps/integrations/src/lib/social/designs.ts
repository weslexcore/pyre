// The social_designs store: Pyre's posts, menus, signs and cards as HTML and
// CSS, edited on /admin/social and by Pyre Agent (/api/agent/pyre). Every
// call checks that the person may open /admin/social; the caller has already
// signed them in. Saves are cleaned (sanitize.ts), compare-and-swap on
// `revision` like journeys and email templates, and leave a snapshot in
// social_design_revisions. Server-only.

import type { PageAccess } from '@/components/admin/adminTools';
import { canViewPage } from '@/components/admin/adminTools';
import { getDb, type SocialDesignRevisionRow, type SocialDesignRow } from '@/lib/db';
import { brandGuide } from './brand';
import { SOCIAL_HREF } from './href';
import { sanitizeFiles } from './sanitize';
import { type DesignInput, designInputSchema, formatIssues, slugify } from './schema';
import { DEFAULT_SIZES, type DesignKind, type DesignSize, isDesignKind } from './sizes';

export { brandGuide };

export interface DesignFiles {
  html: string;
  css: string;
}

export interface DesignSummary {
  id: string;
  slug: string;
  kind: DesignKind;
  title: string;
  description: string;
  sizes: DesignSize[];
  pages: number;
  revision: number;
  templateSlug: string | null;
  updatedAt: string;
  updatedBy: string | null;
  archivedAt: string | null;
  previewPath: string;
}

export interface Design extends DesignSummary {
  files: DesignFiles;
  createdAt: string;
  createdBy: string | null;
}

export interface DesignRevision {
  revision: number;
  title: string;
  sizes: DesignSize[];
  pages: number;
  files: DesignFiles;
  editedBy: string | null;
  note: string | null;
  createdAt: string;
}

export type StoreError = { error: string; status: number; issues?: string[] };

export function previewPath(slug: string): string {
  return `${SOCIAL_HREF}/${slug}`;
}

const NO_ACCESS: StoreError = {
  error: 'This person cannot open Social & Print',
  status: 403,
};
const NO_STORAGE: StoreError = { error: 'Storage unavailable', status: 503 };
const CONFLICT = 'Someone else saved this design since you opened it. Reload to see their changes.';

function allowed(access: PageAccess): boolean {
  return canViewPage(access, SOCIAL_HREF);
}

function toSizes(value: unknown): DesignSize[] {
  return Array.isArray(value) ? (value as DesignSize[]) : [];
}

function toFiles(value: unknown): DesignFiles {
  const files = (value ?? {}) as Partial<DesignFiles>;
  return {
    html: typeof files.html === 'string' ? files.html : '',
    css: typeof files.css === 'string' ? files.css : '',
  };
}

export function toSummary(row: SocialDesignRow): DesignSummary {
  return {
    id: row.id,
    slug: row.slug,
    kind: isDesignKind(row.kind) ? row.kind : 'post',
    title: row.title,
    description: row.description,
    sizes: toSizes(row.sizes),
    pages: row.pages,
    revision: row.revision,
    templateSlug: row.template_slug,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    archivedAt: row.archived_at,
    previewPath: previewPath(row.slug),
  };
}

export function toDesign(row: SocialDesignRow): Design {
  return {
    ...toSummary(row),
    files: toFiles(row.files),
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

const SUMMARY_COLUMNS =
  'id, slug, kind, title, description, sizes, pages, revision, template_slug, updated_at, updated_by, archived_at, created_at, created_by';

export interface ListOptions {
  /** Words to find in the title, slug or description. */
  query?: string;
  kind?: DesignKind;
  includeArchived?: boolean;
  /** Include each design's code (for gallery thumbnails). */
  withFiles?: boolean;
}

/** The designs, newest change first, without their code. */
export async function listDesigns(
  access: PageAccess,
  options: ListOptions = {}
): Promise<(DesignSummary & { files?: DesignFiles })[] | StoreError> {
  if (!allowed(access)) return NO_ACCESS;
  const db = getDb();
  if (!db) return NO_STORAGE;
  let query = db
    .from('social_designs')
    .select(options.withFiles ? `${SUMMARY_COLUMNS}, files` : SUMMARY_COLUMNS)
    .order('updated_at', { ascending: false })
    .limit(500);
  if (!options.includeArchived) query = query.is('archived_at', null);
  if (options.kind) query = query.eq('kind', options.kind);
  const words = options.query?.trim();
  if (words) {
    const term = words.replace(/[%_,()\\]/g, ' ').trim();
    if (term) {
      query = query.or(`title.ilike.%${term}%,slug.ilike.%${term}%,description.ilike.%${term}%`);
    }
  }
  const { data, error } = await query;
  if (error) return { error: error.message, status: 503 };
  return (data as unknown as SocialDesignRow[]).map((row) =>
    options.withFiles ? { ...toSummary(row), files: toFiles(row.files) } : toSummary(row)
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getRow(slugOrId: string): Promise<SocialDesignRow | null> {
  const db = getDb();
  if (!db) return null;
  const column = UUID.test(slugOrId) ? 'id' : 'slug';
  const { data, error } = await db
    .from('social_designs')
    .select('*')
    .eq(column, slugOrId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SocialDesignRow | null) ?? null;
}

/** One design with its code, by slug or id (archived ones too), or null. */
export async function readDesign(
  access: PageAccess,
  slugOrId: string
): Promise<Design | null | StoreError> {
  if (!allowed(access)) return NO_ACCESS;
  if (!getDb()) return NO_STORAGE;
  const row = await getRow(slugOrId);
  return row ? toDesign(row) : null;
}

/** A design's saved versions, newest first. */
export async function listDesignRevisions(
  access: PageAccess,
  designId: string
): Promise<DesignRevision[] | StoreError> {
  if (!allowed(access)) return NO_ACCESS;
  const db = getDb();
  if (!db) return NO_STORAGE;
  const { data, error } = await db
    .from('social_design_revisions')
    .select('*')
    .eq('design_id', designId)
    .order('revision', { ascending: false })
    .limit(50);
  if (error) return { error: error.message, status: 503 };
  return (data as SocialDesignRevisionRow[]).map((row) => ({
    revision: row.revision,
    title: row.title,
    sizes: toSizes(row.sizes),
    pages: row.pages,
    files: toFiles(row.files),
    editedBy: row.edited_by,
    note: row.note,
    createdAt: row.created_at,
  }));
}

async function freeSlug(base: string): Promise<string> {
  const db = getDb();
  if (!db) return base;
  const { data } = await db
    .from('social_designs')
    .select('slug')
    .like('slug', `${base}%`)
    .limit(200);
  const taken = new Set(((data ?? []) as { slug: string }[]).map((row) => row.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 500; n++) {
    const candidate = `${base.slice(0, 58)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 50)}-${Date.now().toString(36)}`;
}

export interface SaveResult {
  design: Design;
  previewPath: string;
  /** What the cleaner took out of the markup, if anything. */
  removed: string[];
}

/**
 * Create or update a design. With a `slug` that exists, `baseRevision` must
 * be its current revision (a save on a stale copy fails with 409). Without
 * one, or with a slug not yet used, it creates the design (from its title
 * when no slug is given, made unique).
 */
export async function saveDesign(
  access: PageAccess,
  actor: string | null,
  input: unknown
): Promise<SaveResult | StoreError> {
  if (!allowed(access)) return NO_ACCESS;
  const db = getDb();
  if (!db) return NO_STORAGE;

  const raw = (input && typeof input === 'object' ? { ...(input as object) } : {}) as Record<
    string,
    unknown
  >;
  if (raw.sizes === undefined && isDesignKind(raw.kind)) {
    raw.sizes = DEFAULT_SIZES[raw.kind].map((size) => ({ size, format: 'png' }));
  }
  const parsed = designInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: 'The design is not valid', status: 400, issues: formatIssues(parsed.error) };
  }
  const value: DesignInput = parsed.data;
  const clean = sanitizeFiles(value.files);
  if (!clean.files.html.replace(/<[^>]*>/g, '').trim() && !/<(img|svg)\b/.test(clean.files.html)) {
    return { error: 'The design has nothing to show', status: 400 };
  }

  const current = value.slug ? await getRow(value.slug) : null;
  const fields = {
    title: value.title,
    kind: value.kind,
    sizes: value.sizes,
    pages: clean.pages,
    files: clean.files,
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.templateSlug !== undefined ? { template_slug: value.templateSlug } : {}),
  };

  let row: SocialDesignRow;
  if (current) {
    if (value.baseRevision === undefined) {
      return { error: 'baseRevision is required to change a design', status: 400 };
    }
    if (current.revision !== value.baseRevision) return { error: CONFLICT, status: 409 };
    const { data, error } = await db
      .from('social_designs')
      .update({ ...fields, revision: current.revision + 1, updated_by: actor })
      .eq('id', current.id)
      .eq('revision', current.revision)
      .select('*')
      .maybeSingle();
    if (error) return { error: error.message, status: 503 };
    if (!data) return { error: CONFLICT, status: 409 };
    row = data as SocialDesignRow;
  } else {
    if (value.baseRevision !== undefined && value.baseRevision !== 0) {
      return { error: 'No such design', status: 404 };
    }
    const slug = value.slug ?? (await freeSlug(slugify(value.title)));
    const { data, error } = await db
      .from('social_designs')
      .insert({ ...fields, slug, revision: 1, created_by: actor, updated_by: actor })
      .select('*')
      .maybeSingle();
    if (error) {
      if (error.code === '23505') {
        return { error: `A design called ${slug} already exists`, status: 409 };
      }
      return { error: error.message, status: 503 };
    }
    if (!data) return { error: 'The design was not saved', status: 503 };
    row = data as SocialDesignRow;
  }

  const { error: revisionError } = await db.from('social_design_revisions').insert({
    design_id: row.id,
    revision: row.revision,
    title: row.title,
    sizes: row.sizes,
    pages: row.pages,
    files: row.files,
    edited_by: actor,
    note: value.note?.trim().slice(0, 500) || null,
  });
  if (revisionError) {
    console.error(
      `[SocialDesigns] revision ${row.revision} of ${row.slug} not recorded: ${revisionError.message}`
    );
  }
  return { design: toDesign(row), previewPath: previewPath(row.slug), removed: clean.removed };
}

/** Archive (or, with `archived: false`, restore) a design. Compare-and-swap like a save. */
export async function archiveDesign(
  access: PageAccess,
  actor: string | null,
  slug: string,
  baseRevision: number,
  archived = true
): Promise<DesignSummary | StoreError> {
  if (!allowed(access)) return NO_ACCESS;
  const db = getDb();
  if (!db) return NO_STORAGE;
  const current = await getRow(slug);
  if (!current) return { error: 'No such design', status: 404 };
  if (current.revision !== baseRevision) return { error: CONFLICT, status: 409 };
  const { data, error } = await db
    .from('social_designs')
    .update({
      archived_at: archived ? new Date().toISOString() : null,
      revision: current.revision + 1,
      updated_by: actor,
    })
    .eq('id', current.id)
    .eq('revision', current.revision)
    .select('*')
    .maybeSingle();
  if (error) return { error: error.message, status: 503 };
  if (!data) return { error: CONFLICT, status: 409 };
  const row = data as SocialDesignRow;
  await db.from('social_design_revisions').insert({
    design_id: row.id,
    revision: row.revision,
    title: row.title,
    sizes: row.sizes,
    pages: row.pages,
    files: row.files,
    edited_by: actor,
    note: archived ? 'Archived' : 'Restored',
  });
  return toSummary(row);
}

export function isStoreError(value: unknown): value is StoreError {
  return Boolean(value && typeof value === 'object' && 'error' in value && 'status' in value);
}

// The names the Pyre Agent ops use.
export { archiveDesign as archive, listDesigns as list, readDesign as read, saveDesign as save };
