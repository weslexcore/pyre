// The house rules for a design, as plain text: what the AI assistant on
// /admin/social and Pyre Agent are told before they write one. Built from the
// shared brand stylesheet and the size table, so it follows them. Server-only.

import brandCss from '../../../../social/shared/brand.css?raw';
import { sharedAssetPaths } from './assets';
import { SIZE_KEYS, SIZES } from './sizes';

/** The custom properties brand.css defines: "--pyre-red: #d15232". */
export function brandTokens(): string[] {
  const root = /:root\s*\{([\s\S]*?)\}/.exec(brandCss)?.[1] ?? '';
  return root
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('--'))
    .map((line) => line.replace(/;$/, ''));
}

export function brandGuide(): string {
  const sizes = SIZE_KEYS.map((key) => {
    const size = SIZES[key];
    const bleed = size.bleedIn ? `, ${size.bleedIn}in bleed per edge` : '';
    return `- ${key}: ${size.w}×${size.h}px, ${size.label}${bleed}`;
  }).join('\n');
  const assets = sharedAssetPaths()
    .map((path) => `- ${path}`)
    .join('\n');
  return `# Pyre social and print designs

Pyre is a sauna and cold plunge bathhouse in Richmond, Virginia. Its designs are calm, warm and
uncluttered: creme paper, deep black type, red and gold accents, generous space, a small pine or
logo mark. Words are short and plain.

## How a design is built
- A design is two files: body markup (HTML) and a stylesheet (CSS). There is no <head>, no
  <script>, no <style> in the markup, no event handlers, and no links. Scripts never run.
- Each page is a top-level <section class="page" data-page="N">, numbered from 1. One page shows
  at a time; a carousel or a two-sided card is several pages.
- The page fills the artboard: give its main element width: 100vw; height: 100vh. Size type and
  spacing in px for the artboard (a 1080px square takes 60 to 120px headlines; a 2550px letter
  sheet takes 200px or more). Layout with flex or grid, never absolute pixel positions from a
  screenshot.
- Name classes after the design, BEM style: .hours-sign, .hours-sign__heading. No Tailwind.
- The shared reset and brand stylesheet are already loaded: use the variables below, not raw
  hex values, and only these fonts.
- Images: only the shared assets below (by their /shared/... path, in <img src> or CSS url()) or
  inline SVG. No other URL loads. Do not invent image files or QR codes.
- Print sizes include bleed: keep text at least 110px from the edge on cards and postcards.

## Brand variables (already defined)
${brandTokens()
  .map((token) => `- ${token}`)
  .join('\n')}

Fonts: var(--font-sans) PP Neue Montreal (400, 600) for text and headings;
var(--font-mono) PP Fraktion Mono Bold for small caps-style labels, times and prices;
var(--font-logo) Eckmannpsych for the Pyre wordmark only. "PPNeueMontrealMono" is also loaded.

## Sizes (the artboards a design exports at)
${sizes}

## Shared assets
${assets}
`;
}
