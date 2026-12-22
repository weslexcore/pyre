// Photos from the public web, as Pyre Agent may put them in an answer. Never
// by their own address: loading an image tells its host the address asked
// for, so an address a page talked the model into composing could carry
// records out. Instead the tools hand the model finished markdown pointing at
// the dashboard's own /api/admin/web-image, with the image's address and a
// signature over it. Only an address a search returned or a page held is
// ever signed, the dashboard refuses any other, and it is the dashboard's
// server that fetches the image, not the reader's browser.
//
// The signature is checked in apps/integrations/src/lib/media/web-image.ts:
// change the two together.

import { createHmac } from 'node:crypto';
import { canonicalUrl } from './web';

/** A photo the model can place by copying `embed` into what it writes. */
export interface WebImage {
  alt: string;
  embed: string;
}

/** The model copies these addresses out by hand, so a very long one is left out. */
const MAX_IMAGE_URL = 600;
const MAX_ALT = 120;
/** Page furniture rather than photos, by what it is usually called. */
const FURNITURE_RE = /(^|[/_.-])(sprite|icons?|favicon|logos?|pixel|spacer|avatar|badge|tracking)([/_.-]|$)/i;
const IMAGE_PATH_RE = /\.(jpe?g|png|gif|webp|avif)$/i;

export function isImageUrl(url: string): boolean {
  return IMAGE_PATH_RE.test(new URL(url).pathname);
}

export function webImageSignature(url: string, secret: string): string {
  return createHmac('sha256', secret).update(`web-image\n${url}`).digest('base64url').slice(0, 22);
}

/** An address as a markdown link target takes it: parentheses would end it early. */
function encodeTarget(value: string): string {
  return encodeURIComponent(value).replace(
    /[()!'*~]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/** One image ready to place, or null for an address that cannot be. */
export function webImage(
  raw: string,
  alt: string,
  secret: string | undefined = process.env.AGENT_API_SECRET
): WebImage | null {
  const url = canonicalUrl(raw);
  if (!url || !secret || url.length > MAX_IMAGE_URL) return null;
  if (/\.svgz?$/i.test(new URL(url).pathname)) return null;
  const label = alt.replace(/[[\]\\\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_ALT) || 'Photo';
  return {
    alt: label,
    embed: `![${label}](/api/admin/web-image?u=${encodeTarget(url)}&s=${webImageSignature(url, secret)})`,
  };
}

/** Several addresses as images, without repeats or page furniture. */
export function webImages(candidates: { url: string; alt: string }[], max: number): WebImage[] {
  const out = new Map<string, WebImage>();
  for (const { url, alt } of candidates) {
    if (out.size >= max) break;
    const canonical = canonicalUrl(url);
    if (!canonical || out.has(canonical) || FURNITURE_RE.test(new URL(canonical).pathname)) continue;
    const image = webImage(canonical, alt);
    if (image) out.set(canonical, image);
  }
  return [...out.values()];
}

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*<?([^\s()>]+(?:\([^\s()]*\)[^\s()>]*)*)>?(?:\s+["'][^)]*)?\)/g;

/** The images of a page read as markdown, their addresses resolved against the page's own. */
export function imagesInPage(markdown: string, pageUrl: string, max = 8): WebImage[] {
  const found: { url: string; alt: string }[] = [];
  for (const match of markdown.matchAll(MARKDOWN_IMAGE_RE)) {
    try {
      found.push({ url: new URL(match[2], pageUrl).toString(), alt: match[1] });
    } catch {
      // Not an address: skip it.
    }
  }
  return webImages(found, max);
}
