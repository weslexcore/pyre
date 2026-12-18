// The Social page (/admin/social) serves the social authoring tool from
// apps/social: its preview shell and every post, built by
// `yarn workspace @pyre/social build` into one JSON bundle (path → base64
// body). Turbo builds it before this app (turbo.json), and Vite bundles the
// JSON into the server function, so every file is served by
// pages/admin/social/app/[...path].ts behind the dashboard's sign-in and the
// Social page grant, never from the public CDN.
//
// The glob (rather than a plain import) keeps `astro dev` and the unit tests
// working when the social app has not been built: the page then explains how
// to build it instead of failing to compile.

export { SOCIAL_HREF } from '@/components/admin/adminTools';
/** Must match SOCIAL_BASE's default in apps/social/scripts/build.ts. */
export const SOCIAL_APP_BASE = '/admin/social/app/';
export const SOCIAL_PREVIEW_URL = `${SOCIAL_APP_BASE}preview/index.html`;

export interface HostedFile {
  type: string;
  base64: string;
  /** Vite's hashed assets/ files, safe to cache for good. */
  immutable: boolean;
}

export interface HostedBundle {
  base: string;
  builtAt: string;
  files: Record<string, HostedFile>;
}

const bundleLoaders = import.meta.glob<HostedBundle>('../../../../social/dist/hosted-bundle.json', {
  import: 'default',
});

let cached: Promise<HostedBundle | null> | null = null;

/** The built social app, or null when it was not built before this app. */
export function loadSocialBundle(): Promise<HostedBundle | null> {
  if (!cached) {
    const load = Object.values(bundleLoaders)[0];
    cached = load ? load() : Promise.resolve(null);
  }
  return cached;
}

/**
 * The bundle key for a request path under SOCIAL_APP_BASE, or null when the
 * path is not one the bundle could hold. A path ending in / maps to its
 * index.html, the way a static host would.
 */
export function bundleKey(rest: string | undefined): string | null {
  if (!rest) return 'preview/index.html';
  let path = rest.replace(/^\/+/, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (path.split('/').some((part) => part === '..' || part === '.')) return null;
  if (path === '' || path.endsWith('/')) path += 'index.html';
  return path;
}

export function cacheControlFor(file: HostedFile): string {
  // private: the files sit behind the sign-in, so no shared cache may keep them.
  return file.immutable ? 'private, max-age=31536000, immutable' : 'private, no-cache';
}
