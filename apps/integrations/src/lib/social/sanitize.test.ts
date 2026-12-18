import { describe, expect, it } from 'vitest';
import {
  countPages,
  ensurePages,
  isAllowedUrl,
  sanitizeCss,
  sanitizeFiles,
  sanitizeHtml,
} from './sanitize';

describe('sanitizeHtml', () => {
  it('keeps ordinary markup, classes and data attributes', () => {
    const html =
      '<section class="page" data-page="1"><h1 class="a__b">Hours &amp; more</h1></section>';
    expect(sanitizeHtml(html).html).toBe(html);
  });

  it('drops scripts, handlers, iframes and forms with their contents', () => {
    const { html, removed } = sanitizeHtml(
      '<div onclick="x()">Hi<script>alert(1)</script><iframe src="https://x"></iframe><form><input></form></div>'
    );
    expect(html).toBe('<div>Hi</div>');
    expect(removed).toEqual(
      expect.arrayContaining(['<script>', '<iframe>', '<form>', 'event handlers'])
    );
  });

  it('keeps shared and inline images, drops remote ones', () => {
    const { html } = sanitizeHtml(
      '<img src="/shared/logos/pyre_logo.svg" alt="Pyre"><img src="https://evil.test/a.png"><img src="javascript:alert(1)">'
    );
    expect(html).toBe('<img src="/shared/logos/pyre_logo.svg" alt="Pyre"><img><img>');
  });

  it('strips hrefs from links', () => {
    expect(sanitizeHtml('<a href="https://x.test">go</a>').html).toBe('<a>go</a>');
  });

  it('keeps inline svg with its attributes and a fragment <use>', () => {
    const { html } = sanitizeHtml(
      '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><path d="M0 0L10 10" fill="url(#g)" onload="x()"/><use href="#g"/><use href="https://x"/></svg>'
    );
    expect(html).toContain('<path d="M0 0L10 10" fill="url(#g)"></path>');
    expect(html).toContain('<use href="#g"></use>');
    expect(html).not.toContain('onload');
    expect(html).not.toContain('https://x');
    expect(html).not.toContain('<foreignobject');
  });

  it('reduces a full document to its body and moves <style> into the stylesheet', () => {
    const { html, css } = sanitizeHtml(
      '<!doctype html><html><head><title>T</title><link rel="stylesheet" href="x.css"><style>.a{color:red}</style></head><body><p class="a">x</p></body></html>'
    );
    expect(html).toBe('<p class="a">x</p>');
    expect(css).toBe('.a{color:red}');
  });

  it('cleans style attributes', () => {
    expect(sanitizeHtml('<div style="background:url(https://x.test/a.png)">x</div>').html).toBe(
      '<div style="background:none">x</div>'
    );
  });

  it('escapes text so it cannot become markup', () => {
    expect(sanitizeHtml('<p>a &lt;script&gt; b</p>').html).toBe('<p>a &lt;script&gt; b</p>');
  });
});

describe('sanitizeCss', () => {
  it('removes imports, remote urls and script hooks', () => {
    const css = sanitizeCss(
      '@import url(https://x.test/a.css); .a { background: url("https://x.test/a.png"); width: expression(alert(1)); -moz-binding: url(x); } .b { background: url(/shared/textures/single-pine-tree.png) }'
    );
    expect(css).not.toContain('@import');
    expect(css).not.toContain('x.test');
    expect(css).not.toContain('expression(');
    expect(css).not.toContain('-moz-binding');
    expect(css).toContain('url(/shared/textures/single-pine-tree.png)');
  });

  it('cannot close the style element it is drawn in', () => {
    expect(sanitizeCss('.a{}</style><script>alert(1)</script>')).not.toContain('</style>');
  });
});

describe('urls', () => {
  it.each([
    ['/shared/fonts/PPNeueMontreal-Regular.woff2', true],
    ['/shared/starters/hours-sign/qr.svg', true],
    ['/shared/../secrets', false],
    ['//evil.test/a.png', false],
    ['https://evil.test/a.png', false],
    ['data:image/png;base64,iVBORw0KGgo=', true],
    ['data:text/html;base64,PHNjcmlwdD4=', false],
  ])('%s → %s', (url, ok) => {
    expect(isAllowedUrl(url)).toBe(ok);
  });
});

describe('pages', () => {
  it('counts distinct page sections', () => {
    expect(
      countPages(
        '<section class="page" data-page="1"></section><section class="page" data-page="2"></section>'
      )
    ).toBe(2);
    expect(countPages('<p>no pages</p>')).toBe(1);
  });

  it('wraps markup with no page section in page 1', () => {
    expect(ensurePages('<p>x</p>')).toBe(
      '<section class="page" data-page="1">\n<p>x</p>\n</section>'
    );
  });

  it('sanitizeFiles cleans both files and reports the pages', () => {
    const result = sanitizeFiles({ html: '<p onclick="x">Hi</p><style>.x{}</style>', css: '.a{}' });
    expect(result.pages).toBe(1);
    expect(result.files.html).toContain('<section class="page" data-page="1">');
    expect(result.files.css).toBe('.a{}\n\n.x{}\n');
  });
});
