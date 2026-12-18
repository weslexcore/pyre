// What Pyre Agent reads of /admin/social, on behalf of the person in the
// conversation: the designs there (posts, stories, menus, cards, signs,
// flyers and the templates they start from), one design with its two files
// (html and css) and its revision, and the house rules a design is written
// to (brand variables, fonts, sizes, shared images). What a save_social_design
// is made from; the writes are ops of their own (lib/pyre-agent/social).
//
// Gated like the page: /admin/social (the store checks it again). Paths come
// back relative; pyre-agents turns previewPath into a link. Server-only.

import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import {
  brandGuide,
  type DesignSummary,
  isStoreError,
  listDesigns,
  readDesign,
} from '@/lib/social/designs';
import { SOCIAL_HREF } from '@/lib/social/href';
import { DEFAULT_SIZES, DESIGN_KINDS, isDesignKind, SIZE_KEYS } from '@/lib/social/sizes';
import type { AgentRead, ReadError } from './types';

export const NO_SOCIAL =
  'This person does not have the Social & Print page (/admin/social), so designs are not available to them; an admin can grant it on /admin/users.';

export function canUseSocial(access: PageAccess): boolean {
  return canViewPage(access, SOCIAL_HREF);
}

const LIST_DEFAULT = 30;
const LIST_MAX = 100;

/** A design as the model reads it in a list: no code, sizes by name. */
export function shapeSummary(design: DesignSummary) {
  return {
    slug: design.slug,
    kind: design.kind,
    title: design.title,
    ...(design.description ? { description: design.description } : {}),
    sizes: design.sizes.map((size) => size.size),
    pages: design.pages,
    revision: design.revision,
    ...(design.templateSlug ? { startedFrom: design.templateSlug } : {}),
    updatedAt: design.updatedAt,
    ...(design.archivedAt ? { archived: true } : {}),
    previewPath: design.previewPath,
  };
}

function storeError(result: { error: string; status: number }): ReadError {
  return { error: result.error, status: result.status };
}

export const socialDesignsRead: AgentRead = {
  canRead: canUseSocial,
  noAccess: NO_SOCIAL,
  async read(_db, reader, input) {
    const query = typeof input.query === 'string' ? input.query.trim().slice(0, 100) : '';
    const kind = isDesignKind(input.kind) ? input.kind : undefined;
    const includeArchived = input.includeArchived === true;
    const limit =
      typeof input.limit === 'number' && Number.isFinite(input.limit)
        ? Math.min(Math.max(Math.trunc(input.limit), 1), LIST_MAX)
        : LIST_DEFAULT;
    const result = await listDesigns(reader.access, {
      ...(query ? { query } : {}),
      ...(kind ? { kind } : {}),
      includeArchived,
    });
    if (isStoreError(result)) return storeError(result);
    return {
      count: result.length,
      designs: result.slice(0, limit).map(shapeSummary),
      ...(result.length > limit ? { more: result.length - limit } : {}),
      notes: [
        'Newest change first. Read one with read_social_design for its html, css and revision.',
        'A template is a design kept to start others from; any design can be a starting point.',
      ],
      url: SOCIAL_HREF,
    };
  },
};

export const socialDesignRead: AgentRead = {
  canRead: canUseSocial,
  noAccess: NO_SOCIAL,
  async read(_db, reader, input) {
    const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
    if (!slug) return { error: 'slug is required (from get_social_designs)' };
    const result = await readDesign(reader.access, slug);
    if (result === null) {
      return {
        error: `There is no design called ${slug}; list them with get_social_designs.`,
        status: 404,
      };
    }
    if (isStoreError(result)) return storeError(result);
    return {
      design: {
        ...shapeSummary(result),
        sizes: result.sizes,
        files: result.files,
      },
      notes: [
        'To change it, save with this slug, baseRevision set to this revision, and only the file that changes, each file whole.',
      ],
    };
  },
};

export const socialGuideRead: AgentRead = {
  canRead: canUseSocial,
  noAccess: NO_SOCIAL,
  async read() {
    return {
      guide: brandGuide(),
      kinds: [...DESIGN_KINDS],
      sizes: [...SIZE_KEYS],
      defaultSizes: DEFAULT_SIZES,
    };
  },
};
