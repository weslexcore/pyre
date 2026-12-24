// Builds the document a design is drawn in: the shared reset and brand CSS
// (fonts, colors, spacing), the design's own stylesheet, and its markup, with
// one page showing. It is loaded into <iframe srcdoc> with a sandbox that
// allows no scripts, and its CSP lets it load nothing but this site's assets
// and inline images. /shared/... paths in the code point at the gated asset
// route (assets.ts). Shared by the server and the browser.

import brandCss from '../../../../social/shared/brand.css?raw';
import resetCss from '../../../../social/shared/reset.css?raw';
import { ASSET_BASE } from './asset-base';
import type { SizeKey } from './sizes';
import { SIZES } from './sizes';

export const DESIGN_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:";

/** Points /shared/... at the dashboard's asset route. */
export function rewriteAssetUrls(code: string, base = ASSET_BASE): string {
  return code
    .replace(/url\(\s*(['"]?)\/shared\//g, (_m, quote: string) => `url(${quote}${base}/shared/`)
    .replace(/\b(src|href)="\/shared\//g, (_m, attr: string) => `${attr}="${base}/shared/`);
}

const TRANSPARENT_CSS = 'html, body, .page, .post { background: transparent !important; }';

export interface DocumentOptions {
  files: { html: string; css: string };
  /** The page to show (1-based); every other page is hidden. */
  page: number;
  size: SizeKey;
  /** Keep the background clear (a transparent PNG). */
  transparent?: boolean;
  /** Where /shared/... is served; the dashboard route by default. */
  assetBase?: string;
}

/** The full HTML document for one page of a design at one size. */
export function buildDesignDocument(options: DocumentOptions): string {
  const { w, h } = SIZES[options.size];
  const base = options.assetBase ?? ASSET_BASE;
  const page = Math.max(1, Math.floor(options.page));
  const frame = `html, body { width: ${w}px; height: ${h}px; overflow: hidden; }
.page { display: none; }
.page[data-page="${page}"] { display: block; width: 100%; height: 100%; }`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${DESIGN_CSP}">
<meta name="viewport" content="width=${w}">
<style>
${rewriteAssetUrls(resetCss, base)}
${rewriteAssetUrls(brandCss, base)}
${frame}
${options.transparent ? TRANSPARENT_CSS : ''}
</style>
<style>
${rewriteAssetUrls(options.files.css, base)}
</style>
</head>
<body>
${rewriteAssetUrls(options.files.html, base)}
</body>
</html>`;
}
