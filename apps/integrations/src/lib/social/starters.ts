// The designs that were files in apps/social (posts/<slug>), turned into
// design records: the page sections of index.html, style.css, and the sizes
// from post.config.ts. Their images are served from
// /shared/starters/<slug>/<file> (assets.ts). The four designs that build
// their pages with a script from a data file (the oil blend cards, gift card,
// credits menu and drinks menu) have no markup to take, so they are listed
// as not importable yet. Server-only.

import type { DesignInput } from './schema';
import { type DesignKind, type DesignSize, isSizeKey } from './sizes';

const PREFIX = '../../../../social/posts/';

const HTML = import.meta.glob<string>('../../../../social/posts/*/index.html', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const CSS = import.meta.glob<string>('../../../../social/posts/*/style.css', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const CONFIG = import.meta.glob<string>('../../../../social/posts/*/post.config.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function slugOf(key: string): string {
  return key.slice(PREFIX.length).split('/')[0] ?? '';
}

function byslug(files: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(files).map(([key, text]) => [slugOf(key), text]));
}

/** The export entries of a post.config.ts, read from its text. */
export function parseConfigSizes(config: string): DesignSize[] {
  const sizes: DesignSize[] = [];
  for (const match of config.matchAll(/\{[^{}]*\bsize:\s*'([\w-]+)'[^{}]*\}/g)) {
    const entry = match[0];
    const size = match[1];
    if (!isSizeKey(size)) continue;
    const format = /format:\s*'(jpg|png|mp4)'/.exec(entry)?.[1];
    if (format === 'mp4') continue;
    const pages = /pages:\s*\[([\d,\s]+)\]/.exec(entry)?.[1];
    sizes.push({
      size,
      format: format === 'jpg' ? 'jpg' : 'png',
      ...(/transparent:\s*true/.test(entry) ? { transparent: true } : {}),
      ...(pages
        ? {
            pages: pages
              .split(',')
              .map((n) => Number(n.trim()))
              .filter((n) => Number.isInteger(n) && n > 0),
          }
        : {}),
    });
  }
  // The same size listed twice (different filenames) is one artboard here.
  return sizes.filter(
    (entry, index) => sizes.findIndex((other) => other.size === entry.size) === index
  );
}

export function kindForSlug(slug: string): DesignKind {
  if (/sign|rules/.test(slug)) return 'sign';
  if (/menu/.test(slug)) return 'menu';
  if (/card|voucher/.test(slug)) return 'card';
  return 'post';
}

function titleOf(html: string, slug: string): string {
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.split('—')[0]?.trim();
  if (title) return title.replace(/&amp;/g, '&');
  return slug.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** Whether a page builds itself with a module script (its markup is filled in at runtime). */
export function isScripted(html: string): boolean {
  return /<script\b(?![^>]*\bsrc="\/shared\/pages\.js")[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(
    html
  );
}

/** Points ./assets/<file> at the starter's shared images. */
export function rewriteStarterAssets(code: string, slug: string): string {
  return code.replace(/(["'(])\.\/assets\//g, `$1/shared/starters/${slug}/`);
}

export interface Starter {
  slug: string;
  title: string;
  /** Null when the design builds itself from data and has no markup to take. */
  input: DesignInput | null;
}

/** Every apps/social post, as a design ready to save (or why it cannot be). */
export function starters(): Starter[] {
  const html = byslug(HTML);
  const css = byslug(CSS);
  const config = byslug(CONFIG);
  return [...html.keys()].sort().map((slug) => {
    const page = html.get(slug) ?? '';
    const title = titleOf(page, slug);
    if (isScripted(page)) return { slug, title, input: null };
    const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(page)?.[1] ?? page;
    const sizes = parseConfigSizes(config.get(slug) ?? '');
    return {
      slug,
      title,
      input: {
        slug,
        title,
        kind: kindForSlug(slug),
        sizes: sizes.length ? sizes : [{ size: 'square', format: 'png' }],
        files: {
          html: rewriteStarterAssets(body.trim(), slug),
          css: rewriteStarterAssets(css.get(slug) ?? '', slug),
        },
        description: 'Imported from the social authoring tool (apps/social).',
        note: 'Imported from apps/social',
      },
    };
  });
}
