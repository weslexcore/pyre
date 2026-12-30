import { describe, expect, it } from 'vitest';
import { buildDesignDocument } from './document';
import { sanitizeFiles } from './sanitize';
import { designInputSchema } from './schema';
import { kindForSlug, parseConfigSizes, starters } from './starters';

describe('starters', () => {
  const all = starters();

  it('finds every apps/social post', () => {
    expect(all.length).toBeGreaterThanOrEqual(16);
    expect(all.map((s) => s.slug)).toContain('hours-sign');
  });

  it('lists the four script-built designs as not importable', () => {
    const scripted = all.filter((s) => s.input === null).map((s) => s.slug);
    expect(scripted.sort()).toEqual([
      'essential-oil-blends',
      'gift-card',
      'menu-credits-sheet',
      'menu-drinks-sheet',
    ]);
  });

  it('turns every other post into a valid design with its sizes and pages', () => {
    for (const starter of all) {
      if (!starter.input) continue;
      expect(designInputSchema.safeParse(starter.input).success, starter.slug).toBe(true);
      const clean = sanitizeFiles(starter.input.files);
      expect(clean.files.html, starter.slug).toContain('data-page="1"');
      expect(clean.files.html, starter.slug).not.toContain('<script');
      expect(clean.files.html, starter.slug).not.toContain('./assets/');
      expect(clean.files.css, starter.slug).not.toContain('./assets/');
      expect(starter.input.sizes.length, starter.slug).toBeGreaterThan(0);
    }
  });

  it('keeps the asset paths of imported images', () => {
    const review = all.find((s) => s.slug === 'google-review-card');
    expect(review?.input?.files.html).toContain(
      '/shared/starters/google-review-card/review-qr.svg'
    );
  });
});

describe('parseConfigSizes', () => {
  it('reads sizes, formats, transparency and pages', () => {
    expect(
      parseConfigSizes(`exports: [
        { size: 'tall-menu', format: 'png', transparent: true, pages: [1] },
        { size: 'portrait', format: 'png', pages: [2, 3] },
        { size: 'reel', format: 'mp4' },
      ]`)
    ).toEqual([
      { size: 'tall-menu', format: 'png', transparent: true, pages: [1] },
      { size: 'portrait', format: 'png', pages: [2, 3] },
    ]);
  });
});

describe('kindForSlug', () => {
  it.each([
    ['hours-sign', 'sign'],
    ['rules-sheet', 'sign'],
    ['harvest-moon-menu', 'menu'],
    ['bft-voucher-15-off', 'card'],
    ['connection-card', 'card'],
  ])('%s → %s', (slug, kind) => expect(kindForSlug(slug)).toBe(kind));
});

describe('buildDesignDocument', () => {
  it('shows one page at the artboard size, with assets on the gated route and a CSP', () => {
    const doc = buildDesignDocument({
      files: {
        html: '<section class="page" data-page="1"><img src="/shared/logos/pyre_logo.svg"></section>',
        css: '.x { background: url(/shared/textures/single-pine-tree.png) }',
      },
      page: 2,
      size: 'square',
    });
    expect(doc).toContain('Content-Security-Policy');
    expect(doc).toContain('width: 1080px; height: 1080px');
    expect(doc).toContain('.page[data-page="2"]');
    expect(doc).toContain('src="/admin/social/assets/shared/logos/pyre_logo.svg"');
    expect(doc).toContain('url(/admin/social/assets/shared/textures/single-pine-tree.png)');
    expect(doc).toContain('url("/admin/social/assets/shared/fonts/PPNeueMontreal-Regular.woff2")');
  });
});
