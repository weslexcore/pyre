// Pyre Agent's writes on /admin/social: save a design (a new one, or a
// change to one against the revision it read) and archive or restore one.
// /api/agent/pyre calls these as the person in the conversation; the store
// (lib/social/designs) checks the Social page grant again, cleans the files,
// compare-and-swaps on revision and keeps every save as a revision, so a
// change is never lost and a stale one never overwrites a person's edit.
//
// The agent may send only the file that changes; the rest comes from the
// design as stored. A new design can start from another (fromSlug): its
// files are copied unless the agent wrote its own, and it is recorded as the
// starting point. The person is the editor of record; the note says it came
// from Pyre Agent. Nothing is posted or printed from here. Server-only.

import type { PageAccess } from '@/components/admin/adminTools';
import {
  archiveDesign,
  type Design,
  isStoreError,
  readDesign,
  type SaveResult,
  type StoreError,
  saveDesign,
} from '@/lib/social/designs';
import { isSizeKey } from '@/lib/social/sizes';
import { shapeSummary } from './reads/social';

export interface SocialStore {
  read(access: PageAccess, slug: string): Promise<Design | null | StoreError>;
  save(access: PageAccess, actor: string | null, input: unknown): Promise<SaveResult | StoreError>;
  archive: typeof archiveDesign;
}

const STORE: SocialStore = { read: readDesign, save: saveDesign, archive: archiveDesign };

export interface AgentResult {
  status: number;
  body: Record<string, unknown>;
}

function str(value: unknown, max: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

/** Sizes as names ("square") or as the store's objects; anything else is left for the store to refuse. */
function toSizes(value: unknown): unknown {
  if (!Array.isArray(value)) return undefined;
  return value.map((size) => (isSizeKey(size) ? { size, format: 'png' } : size));
}

function agentNote(note: string | undefined): string {
  const text = note?.trim().replace(/\s+/g, ' ');
  return `Pyre Agent: ${text || 'saved from a conversation'}`.slice(0, 500);
}

/** A refusal, with the design's current revision when it moved on. */
async function failure(
  store: SocialStore,
  access: PageAccess,
  slug: string | undefined,
  error: StoreError
): Promise<AgentResult> {
  const body: Record<string, unknown> = { error: error.error };
  if (error.issues?.length) body.issues = error.issues;
  if (error.status === 409 && slug) {
    const current = await store.read(access, slug).catch(() => null);
    if (current && !isStoreError(current)) body.revision = current.revision;
  }
  return { status: error.status, body };
}

function saved(result: SaveResult): AgentResult {
  return {
    status: 200,
    body: {
      design: shapeSummary(result.design),
      previewPath: result.previewPath,
      ...(result.removed.length ? { removed: result.removed } : {}),
    },
  };
}

export async function saveDesignForAgent(
  access: PageAccess,
  email: string,
  input: Record<string, unknown>,
  store: SocialStore = STORE
): Promise<AgentResult> {
  const slug = str(input.slug, 80)?.trim() || undefined;
  const fromSlug = str(input.fromSlug, 80)?.trim() || undefined;
  const files = (input.files && typeof input.files === 'object' ? input.files : {}) as Record<
    string,
    unknown
  >;
  const html = typeof files.html === 'string' ? files.html : undefined;
  const css = typeof files.css === 'string' ? files.css : undefined;
  const baseRevision = typeof input.baseRevision === 'number' ? input.baseRevision : undefined;
  const note = agentNote(str(input.note, 400));

  if (slug && fromSlug) {
    return {
      status: 400,
      body: {
        error:
          'fromSlug is for a new design only; to change one, give its slug and the files that change.',
      },
    };
  }

  if (slug) {
    const current = await store.read(access, slug);
    if (isStoreError(current)) return failure(store, access, undefined, current);
    if (current) {
      if (baseRevision === undefined) {
        return {
          status: 400,
          body: {
            error:
              'To change a design, pass the revision read_social_design returned as baseRevision.',
            revision: current.revision,
          },
        };
      }
      const result = await store.save(access, email, {
        slug,
        title: str(input.title, 200) ?? current.title,
        kind: input.kind ?? current.kind,
        sizes: toSizes(input.sizes) ?? current.sizes,
        files: { html: html ?? current.files.html, css: css ?? current.files.css },
        baseRevision,
        ...(input.description !== undefined ? { description: str(input.description, 2000) } : {}),
        note,
      });
      return isStoreError(result) ? failure(store, access, slug, result) : saved(result);
    }
    if (baseRevision) {
      return {
        status: 404,
        body: { error: `There is no design called ${slug}; list them with get_social_designs.` },
      };
    }
  }

  let start: Design | null = null;
  if (fromSlug) {
    const found = await store.read(access, fromSlug);
    if (isStoreError(found)) return failure(store, access, undefined, found);
    if (!found) {
      return {
        status: 404,
        body: { error: `There is no design called ${fromSlug} to start from.` },
      };
    }
    start = found;
  }
  if (!start && html === undefined) {
    return {
      status: 400,
      body: {
        error:
          'A new design needs its html, or fromSlug to start from an existing design or template.',
      },
    };
  }
  const title = str(input.title, 200) ?? (start ? `${start.title} copy` : undefined);
  const kind = input.kind ?? (start?.kind === 'template' ? undefined : start?.kind);
  const result = await store.save(access, email, {
    ...(slug ? { slug } : {}),
    title,
    kind,
    ...(input.sizes !== undefined
      ? { sizes: toSizes(input.sizes) }
      : start && (!kind || kind === start.kind)
        ? { sizes: start.sizes }
        : {}),
    files: { html: html ?? start?.files.html ?? '', css: css ?? start?.files.css ?? '' },
    ...(start ? { templateSlug: start.slug } : {}),
    ...(input.description !== undefined ? { description: str(input.description, 2000) } : {}),
    note,
  });
  return isStoreError(result) ? failure(store, access, undefined, result) : saved(result);
}

export async function archiveDesignForAgent(
  access: PageAccess,
  email: string,
  input: Record<string, unknown>,
  store: SocialStore = STORE
): Promise<AgentResult> {
  const slug = str(input.slug, 80)?.trim();
  if (!slug) return { status: 400, body: { error: 'slug is required' } };
  if (typeof input.baseRevision !== 'number') {
    return { status: 400, body: { error: 'baseRevision is required (from read_social_design)' } };
  }
  const result = await store.archive(
    access,
    email,
    slug,
    input.baseRevision,
    input.restore !== true
  );
  if (isStoreError(result)) return failure(store, access, slug, result);
  return { status: 200, body: { design: shapeSummary(result), previewPath: result.previewPath } };
}
