// Pyre Agent's hands on the Social page (/admin/social): it reads the
// designs there (posts, menus, cards, signs and the templates they start
// from), reads the brand guide the page keeps, and writes design files —
// a new design, a change to one, or setting one aside. Every call goes to the
// integrations app's /api/agent/pyre as the person in the conversation, which
// checks the Social page grant fresh, keeps each save as a new revision
// (nothing is lost), and cleans the files before they are stored or shown.
//
// The reads are area reads (./area-reads: social_designs, social_design,
// social_guide). The writes are their own ops, social_design_save and
// social_design_archive, and need the same grant: holding the Social page is
// what lets someone make designs there by hand, so it is what lets them ask
// for one. A design is a draft on the dashboard until a person exports,
// prints or posts it; nothing here publishes anywhere.

import { postAgentApi } from '../api';
import type { KnowledgeScope } from '../role';
import { siteUrl } from './urls';

/** The kinds and artboards the Social page takes: integrations' lib/social/sizes.ts, kept in step. */
export const DESIGN_KINDS = ['post', 'story', 'menu', 'card', 'sign', 'flyer', 'template'] as const;
export const SIZE_KEYS = [
  'square',
  'portrait',
  'landscape',
  'story',
  'reel',
  'small-menu',
  'postcard-4x6',
  'business-card',
  'index-card',
  'letter',
  'letter-landscape',
  'tall-menu',
] as const;

/**
 * The dashboard answers with relative paths (previewPath); the model links
 * an absolute previewUrl, on the same site as every other dashboard link.
 */
export function withPreviewUrls(body: Record<string, unknown>): Record<string, unknown> {
  const link = (value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    if (typeof record.previewPath !== 'string') return value;
    const { previewPath, ...rest } = record;
    return { ...rest, previewUrl: siteUrl(previewPath as string) };
  };
  const out = link(body) as Record<string, unknown>;
  if (out.design) out.design = link(out.design);
  if (Array.isArray(out.designs)) out.designs = out.designs.map(link);
  if (typeof out.url === 'string' && out.url.startsWith('/')) out.url = siteUrl(out.url);
  return out;
}

/** The Social page grant, as the scope carries it: any of the page's reads. */
export function canUseSocial(scope: KnowledgeScope): boolean {
  return scope.reads.includes('social_designs');
}

const NO_SOCIAL =
  'This person does not have the Social & Print page (/admin/social), so designs are not available to them; an admin can grant it on /admin/users.';

/** A design's files: its markup and its styles, each whole. */
export interface DesignFiles {
  html?: string;
  css?: string;
}

export const MAX_DESIGN_BYTES = 400_000;

export interface SaveDesignInput {
  /** Omit for a new design; the slug from get_social_designs to change one. */
  slug?: string;
  title?: string;
  kind?: string;
  sizes?: string[];
  description?: string;
  /** On a change, only the files given are replaced. */
  files?: DesignFiles;
  /** The design or template a new one starts from; its files are copied first. */
  fromSlug?: string;
  /** The revision read with read_social_design; required to change a design. */
  baseRevision?: number;
  /** One line for the version history: what changed and why. */
  note?: string;
}

/** Local checks the model can fix before the network: the server repeats them, and more. */
export function checkDesignFiles(input: SaveDesignInput): string | null {
  const html = input.files?.html ?? '';
  const css = input.files?.css ?? '';
  const bytes = Buffer.byteLength(html, 'utf8') + Buffer.byteLength(css, 'utf8');
  if (bytes > MAX_DESIGN_BYTES) {
    return `The files come to ${Math.round(bytes / 1000)} KB; a design holds at most ${MAX_DESIGN_BYTES / 1000} KB.`;
  }
  if (!input.slug && !input.fromSlug && !html.trim()) {
    return 'A new design needs its html, or fromSlug to start from an existing design or template.';
  }
  if (input.slug && input.baseRevision === undefined) {
    return 'To change a design, read it first with read_social_design and pass the revision it returned as baseRevision.';
  }
  if (input.slug && input.fromSlug) {
    return 'fromSlug is for a new design only; to change one, give its slug and the files that change.';
  }
  return null;
}

async function callSocial(
  scope: KnowledgeScope,
  sessionId: string | null,
  op: 'social_design_save' | 'social_design_archive',
  input: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!canUseSocial(scope)) return { error: NO_SOCIAL };
  if (!scope.email) return { error: 'This session has no asker email; this is unavailable.' };
  if (!sessionId) return { error: 'This session has no id, so nothing can be saved from it.' };
  // No abort signal: a save finishes even when the person presses Stop, so a
  // stopped turn never leaves half a design.
  const { status, body } = await postAgentApi('/api/agent/pyre', {
    email: scope.email,
    sessionId,
    op,
    input,
  });
  if (status >= 400) {
    return {
      error: typeof body.error === 'string' ? body.error : `Request failed (HTTP ${status})`,
      ...(typeof body.revision === 'number' ? { revision: body.revision } : {}),
    };
  }
  return withPreviewUrls(body);
}

/** Create a design, or change one against the revision read. */
export function saveSocialDesign(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: SaveDesignInput
): Promise<Record<string, unknown>> {
  const problem = checkDesignFiles(input);
  if (problem) return Promise.resolve({ error: problem });
  return callSocial(scope, sessionId, 'social_design_save', input as Record<string, unknown>);
}

/** Set a design aside (it leaves the page's list; its history stays and it can come back). */
export function archiveSocialDesign(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: { slug: string; baseRevision: number; restore?: boolean }
): Promise<Record<string, unknown>> {
  return callSocial(scope, sessionId, 'social_design_archive', input);
}
