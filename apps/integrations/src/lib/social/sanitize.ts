// Cleans a design's markup and stylesheet before it is saved or drawn. The
// frame that renders a design runs no scripts and its CSP allows no network
// beyond this site (document.ts), so this is the second line, not the only
// one: it keeps the stored code to plain markup that a person can read and
// edit, and drops anything that could run, navigate, or reach another site.
//
// Markup: an allowlist of HTML and inline-SVG elements and attributes.
// <script>, <iframe>, forms, event handlers and the like are dropped with
// their contents; a <style> element's text is moved into the stylesheet; a
// full document (<html><head><body>) is reduced to its body. URLs survive
// only when they point at the shared brand assets (/shared/...), an inline
// image (data:image/...), or, on SVG <use>, a fragment (#id).
//
// Stylesheet: @import and any url() outside the same allowlist are removed,
// as are the old script-in-CSS hooks (expression(), behavior, -moz-binding),
// and "</" is escaped so the text cannot close the <style> it is drawn in.

import { Parser } from 'htmlparser2';

const HTML_TAGS = new Set([
  'a',
  'abbr',
  'address',
  'article',
  'aside',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'ins',
  'li',
  'main',
  'mark',
  'nav',
  'ol',
  'p',
  'pre',
  's',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'wbr',
]);

const SVG_TAGS = new Set([
  'circle',
  'clippath',
  'defs',
  'desc',
  'ellipse',
  'g',
  'line',
  'lineargradient',
  'mask',
  'path',
  'pattern',
  'polygon',
  'polyline',
  'radialgradient',
  'rect',
  'stop',
  'svg',
  'symbol',
  'text',
  'textpath',
  'title',
  'tspan',
  'use',
]);

const VOID_TAGS = new Set(['br', 'hr', 'img', 'wbr']);

/** Dropped together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  'script',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'frame',
  'frameset',
  'applet',
  'form',
  'button',
  'input',
  'select',
  'textarea',
  'option',
  'title',
  'math',
  'video',
  'audio',
  'canvas',
  'foreignobject',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
]);

const GLOBAL_ATTRS = new Set(['class', 'id', 'style', 'title', 'lang', 'dir', 'role', 'hidden']);

const TAG_ATTRS: Record<string, Set<string>> = {
  img: new Set(['src', 'alt', 'width', 'height', 'loading', 'decoding']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  ol: new Set(['start', 'reversed', 'type']),
  time: new Set(['datetime']),
};

const SVG_ATTRS = new Set([
  'clip-path',
  'clip-rule',
  'clippathunits',
  'cx',
  'cy',
  'd',
  'display',
  'dominant-baseline',
  'dx',
  'dy',
  'fill',
  'fill-opacity',
  'fill-rule',
  'font-family',
  'font-size',
  'font-weight',
  'fx',
  'fy',
  'gradienttransform',
  'gradientunits',
  'height',
  'href',
  'letter-spacing',
  'mask',
  'maskunits',
  'offset',
  'opacity',
  'pathlength',
  'patterncontentunits',
  'patterntransform',
  'patternunits',
  'points',
  'preserveaspectratio',
  'r',
  'rx',
  'ry',
  'spreadmethod',
  'startoffset',
  'stop-color',
  'stop-opacity',
  'stroke',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-opacity',
  'stroke-width',
  'text-anchor',
  'transform',
  'vector-effect',
  'version',
  'viewbox',
  'visibility',
  'width',
  'x',
  'x1',
  'x2',
  'xlink:href',
  'xmlns',
  'xmlns:xlink',
  'y',
  'y1',
  'y2',
]);

/** A shared brand asset: /shared/fonts/..., /shared/logos/..., never "..". */
const SHARED_PATH = /^\/shared\/[A-Za-z0-9_-][A-Za-z0-9._/-]*$/;
const DATA_IMAGE =
  /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml|avif)(?:;[a-z0-9=;+-]*)?,[A-Za-z0-9+/=%._~-]*$/i;

/** A URL a design may use: a shared asset or an inline image. */
export function isAllowedUrl(raw: string): boolean {
  const url = raw.trim();
  if (SHARED_PATH.test(url)) return !url.includes('..') && !url.includes('//');
  return DATA_IMAGE.test(url.replace(/\s+/g, ''));
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function attrAllowed(tag: string, name: string, svg: boolean): boolean {
  if (name.startsWith('on')) return false;
  if (GLOBAL_ATTRS.has(name)) return true;
  if (/^data-[a-z0-9_.-]+$/.test(name) || /^aria-[a-z]+$/.test(name)) return true;
  if (svg) return SVG_ATTRS.has(name);
  return TAG_ATTRS[tag]?.has(name) ?? false;
}

function cleanAttr(tag: string, name: string, value: string): string | null {
  if (name === 'style') {
    const css = sanitizeCss(value);
    return css.trim() ? css : null;
  }
  if (name === 'src') return isAllowedUrl(value) ? value.trim() : null;
  if (name === 'href' || name === 'xlink:href') {
    // Only an SVG <use> pointing inside the design; links go nowhere.
    return tag === 'use' && /^#[A-Za-z][\w-]*$/.test(value.trim()) ? value.trim() : null;
  }
  // Presentation attributes on SVG may hold url(#gradient) and nothing else.
  if (/url\s*\(/i.test(value)) {
    return /^url\(\s*#[A-Za-z][\w-]*\s*\)$/.test(value.trim()) ? value.trim() : null;
  }
  return value;
}

export interface SanitizedMarkup {
  html: string;
  /** The text of any <style> elements, to be added to the stylesheet. */
  css: string;
  /** What was taken out, for the person or the model to see. */
  removed: string[];
}

/** The allowlisted markup, as a string. */
export function sanitizeHtml(input: string): SanitizedMarkup {
  const out: string[] = [];
  const styles: string[] = [];
  const removed = new Set<string>();
  // Tags whose open was written (so their close is too), innermost last.
  const stack: { tag: string; kept: boolean; svg: boolean }[] = [];
  let dropDepth = 0;
  let inStyle = 0;

  const inSvg = () => stack.some((entry) => entry.kept && entry.tag === 'svg');

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = name.toLowerCase();
        if (dropDepth > 0) {
          stack.push({ tag, kept: false, svg: false });
          if (!VOID_TAGS.has(tag)) dropDepth++;
          return;
        }
        if (tag === 'style') {
          inStyle++;
          stack.push({ tag, kept: false, svg: false });
          return;
        }
        if (DROP_WITH_CONTENT.has(tag)) {
          removed.add(`<${tag}>`);
          stack.push({ tag, kept: false, svg: false });
          if (!VOID_TAGS.has(tag)) dropDepth++;
          return;
        }
        const svg = tag === 'svg' || inSvg();
        const kept = svg ? SVG_TAGS.has(tag) : HTML_TAGS.has(tag);
        stack.push({ tag, kept, svg });
        if (!kept) {
          // html/body/unknown wrappers: keep their children, drop the tag.
          if (!['html', 'head', 'body', 'link', 'meta', 'base'].includes(tag))
            removed.add(`<${tag}>`);
          return;
        }
        let open = `<${tag}`;
        for (const [rawName, rawValue] of Object.entries(attribs)) {
          const attr = rawName.toLowerCase();
          if (!attrAllowed(tag, attr, svg)) {
            removed.add(attr.startsWith('on') ? 'event handlers' : `${attr} attribute`);
            continue;
          }
          const value = cleanAttr(tag, attr, rawValue);
          if (value === null) {
            removed.add(attr === 'src' || attr.endsWith('href') ? 'outside links' : `${attr}`);
            continue;
          }
          open += value === '' && attr !== 'alt' ? ` ${attr}` : ` ${attr}="${escapeAttr(value)}"`;
        }
        out.push(`${open}>`);
      },
      ontext(text) {
        if (inStyle > 0) {
          styles.push(text);
          return;
        }
        if (dropDepth > 0) return;
        out.push(escapeText(text));
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        const entry = stack.pop();
        if (!entry) return;
        if (tag === 'style' && inStyle > 0) {
          inStyle--;
          return;
        }
        if (dropDepth > 0) {
          if (!VOID_TAGS.has(entry.tag)) dropDepth--;
          return;
        }
        if (!entry.kept || VOID_TAGS.has(entry.tag)) return;
        // Self-closed SVG elements (<path />) close here too.
        out.push(`</${entry.tag}>`);
      },
      oncomment() {},
      onprocessinginstruction() {},
    },
    { decodeEntities: true, recognizeSelfClosing: true }
  );
  parser.write(input);
  parser.end();

  const css = styles.join('\n');
  return {
    html: out.join('').trim(),
    css: css ? sanitizeCss(css) : '',
    removed: [...removed].sort(),
  };
}

/** The stylesheet with anything that could load, run, or escape removed. */
export function sanitizeCss(input: string): string {
  let css = input.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    // Keep comments (people read them) but not ones that could close <style>.
    comment.replace(/<\//g, '<\\/')
  );
  css = css.replace(/@import[^;]*;?/gi, '');
  css = css.replace(/@charset[^;]*;?/gi, '');
  css = css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (whole, _quote: string, target: string) =>
    isAllowedUrl(target) || /^#[A-Za-z][\w-]*$/.test(target.trim()) ? whole : 'none'
  );
  // A url( the pattern above did not match (unbalanced, escaped): not allowed.
  css = css.replace(/url\(\s*(?!['"]?(?:\/shared\/|data:image\/|#))/gi, 'none(');
  css = css.replace(/expression\s*\(/gi, 'none(');
  css = css.replace(/(?:-moz-binding|behavior)\s*:[^;}]*/gi, '');
  css = css.replace(/javascript:/gi, '');
  css = css.replace(/<\//g, '<\\/');
  return css;
}

/** How many pages a design's markup holds: its distinct data-page sections, at least 1. */
export function countPages(html: string): number {
  const pages = new Set<string>();
  for (const match of html.matchAll(/\bdata-page="(\d+)"/g)) pages.add(match[1] ?? '');
  return Math.max(1, pages.size);
}

/**
 * Markup with every part inside a page section: markup with none is wrapped
 * in page 1, so the renderer can always show one page at a time.
 */
export function ensurePages(html: string): string {
  if (
    /\bclass="[^"]*\bpage\b[^"]*"[^>]*\bdata-page="\d+"|\bdata-page="\d+"[^>]*\bclass="[^"]*\bpage\b/.test(
      html
    )
  ) {
    return html;
  }
  return `<section class="page" data-page="1">\n${html}\n</section>`;
}

/** A design's files, cleaned: the stored form. */
export function sanitizeFiles(files: { html: string; css: string }): {
  files: { html: string; css: string };
  pages: number;
  removed: string[];
} {
  const markup = sanitizeHtml(files.html);
  const html = ensurePages(markup.html);
  const css = [sanitizeCss(files.css).trim(), markup.css.trim()].filter(Boolean).join('\n\n');
  return {
    files: { html, css: css ? `${css}\n` : '' },
    pages: countPages(html),
    removed: markup.removed,
  };
}
