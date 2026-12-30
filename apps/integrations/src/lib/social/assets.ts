// The shared brand assets a design may use (fonts, logos, textures,
// dividers) and the images the imported designs came with, served to signed-in
// /admin/social users from /admin/social/assets/... (pages/admin/social/assets).
// The files stay where the social authoring tool keeps them (apps/social);
// they are bundled here as inline data and decoded per request, so nothing is
// published under a public URL (the fonts are licensed for Pyre's use).
// Server-only.

// Lazy loaders: a font is only decoded when a design asks for it.
const SHARED = import.meta.glob<string>(
  [
    '../../../../social/shared/fonts/*.woff2',
    '../../../../social/shared/logos/*.svg',
    '../../../../social/shared/textures/*.png',
    '../../../../social/shared/dividers/*/*.{png,svg}',
  ],
  { query: '?inline', import: 'default' }
);

const STARTER_IMAGES = import.meta.glob<string>(
  '../../../../social/posts/*/assets/*.{png,svg,jpg,jpeg,webp}',
  { query: '?inline', import: 'default' }
);

const PREFIX = '../../../../social/';

export { ASSET_BASE } from './asset-base';

/**
 * The loader for a design path ("shared/logos/pyre_logo.svg",
 * "shared/starters/<slug>/<file>"), or null when there is no such asset.
 */
function loaderFor(path: string): (() => Promise<string>) | null {
  if (path.includes('..')) return null;
  const starter = /^shared\/starters\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(path);
  if (starter) return STARTER_IMAGES[`${PREFIX}posts/${starter[1]}/assets/${starter[2]}`] ?? null;
  return SHARED[`${PREFIX}${path}`] ?? null;
}

export interface Asset {
  body: Uint8Array<ArrayBuffer>;
  contentType: string;
}

/** Decodes an asset's inline data URL into its bytes and type. */
export function decodeDataUrl(dataUrl: string): Asset | null {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const [, contentType = 'application/octet-stream', base64, data = ''] = match;
  const body = base64
    ? new Uint8Array(Buffer.from(data, 'base64'))
    : new TextEncoder().encode(decodeURIComponent(data));
  return { body, contentType };
}

/** One asset by its path under /shared, or null. */
export async function loadAsset(path: string): Promise<Asset | null> {
  const load = loaderFor(path);
  if (!load) return null;
  return decodeDataUrl(await load());
}

/** Every shared asset path a design may reference, for the brand guide. */
export function sharedAssetPaths(): string[] {
  return Object.keys(SHARED)
    .map((key) => `/${key.slice(PREFIX.length)}`)
    .sort();
}
