// What a social design is made of, checked on every save: the shape of
// sizes, the slug, the length limits. The markup itself is cleaned by
// sanitize.ts, not rejected. Shared by the server and the browser.

import { z } from 'zod';
import { DESIGN_KINDS, SIZE_KEYS } from './sizes';

export const MAX_HTML = 200_000;
export const MAX_CSS = 100_000;
export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 2_000;
export const MAX_PAGES = 40;

/** A slug: lowercase words and digits joined by hyphens, 3 to 64 characters. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

export function slugify(title: string): string {
  const base = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
    .replace(/-+$/g, '');
  return base.length >= 3 ? base : `design-${base || 'new'}`.slice(0, 56);
}

export const designSizeSchema = z.object({
  size: z.enum(SIZE_KEYS),
  format: z.enum(['png', 'jpg']).default('png'),
  transparent: z.boolean().optional(),
  pages: z.array(z.number().int().min(1).max(MAX_PAGES)).max(MAX_PAGES).optional(),
});

export const designFilesSchema = z.object({
  html: z.string().max(MAX_HTML),
  css: z.string().max(MAX_CSS),
});

export const designInputSchema = z.object({
  slug: z.string().regex(SLUG_PATTERN).optional(),
  title: z.string().trim().min(1).max(MAX_TITLE),
  description: z.string().max(MAX_DESCRIPTION).optional(),
  kind: z.enum(DESIGN_KINDS),
  sizes: z.array(designSizeSchema).min(1).max(12),
  files: designFilesSchema,
  baseRevision: z.number().int().min(0).optional(),
  templateSlug: z.string().regex(SLUG_PATTERN).nullish(),
  note: z.string().max(500).optional(),
});

export type DesignInput = z.infer<typeof designInputSchema>;

export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.join('.');
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}
