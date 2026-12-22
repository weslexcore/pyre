// Photos from the web as the agent is given them: finished markdown on the
// dashboard's own route, signed, and only for addresses the tools saw. The
// dashboard's half is apps/integrations/src/lib/media/web-image.test.ts,
// which pins the same signature.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryKnownUrls, readWebPage, shapeSearchResults } from '../agent/lib/knowledge/web';
import { imagesInPage, webImage, webImageSignature } from '../agent/lib/knowledge/web-image';

const URL_ = 'https://harvia.com/photos/cilindro.jpg?w=800&h=600';

beforeEach(() => {
  vi.stubEnv('AGENT_API_SECRET', 'test-secret');
});

/** The address inside an embed. */
const shown = (embed: string) =>
  new URL(/\((.+)\)$/.exec(embed)?.[1] ?? '', 'https://x.co').searchParams.get('u');

describe('webImage', () => {
  it('signs the address the way the dashboard checks it', () => {
    expect(webImageSignature(URL_, 'test-secret')).toBe('5ddsfSQUfgDiRwQT3GpUk3');
    expect(webImage(URL_, 'A [big] heater')?.embed).toBe(
      `![A big heater](/api/admin/web-image?u=${encodeURIComponent(URL_)}&s=5ddsfSQUfgDiRwQT3GpUk3)`
    );
  });

  it('keeps parentheses from ending the link', () => {
    const image = webImage('https://a.co/valve_(brass).png', 'Valve');
    expect(image?.embed).toContain('valve_%28brass%29.png');
    expect(shown(image?.embed ?? '')).toBe('https://a.co/valve_(brass).png');
  });

  it('gives nothing for what cannot be shown', () => {
    expect(webImage('http://a.co/x.png', 'x')).toBeNull();
    expect(webImage('https://a.co/x.svg', 'x')).toBeNull();
    expect(webImage(`https://a.co/${'x'.repeat(700)}.png`, 'x')).toBeNull();
    vi.stubEnv('AGENT_API_SECRET', '');
    expect(webImage(URL_, 'x')).toBeNull();
  });
});

describe('what the web tools hand back', () => {
  it('a page’s photos, resolved, once each, without its furniture', () => {
    const page = [
      '![Logo](/img/logo.png)',
      '![Heater](/photos/heater.jpg "The heater")',
      '[![Stones](https://cdn.a.co/stones_(1).webp)](/stones)',
      '![Heater again](/photos/heater.jpg)',
      '![](data:image/png;base64,AAAA)',
    ].join('\n');
    const images = imagesInPage(page, 'https://a.co/products/x');
    expect(images.map((i) => i.alt)).toEqual(['Heater', 'Stones']);
    expect(images.map((i) => shown(i.embed))).toEqual([
      'https://a.co/photos/heater.jpg',
      'https://cdn.a.co/stones_(1).webp',
    ]);
  });

  it('a search result’s photos', () => {
    const results = shapeSearchResults({
      results: [
        {
          title: 'Cilindro',
          url: 'https://harvia.com/cilindro',
          image: URL_,
          extras: { imageLinks: [URL_, 'https://harvia.com/b.png', 7] },
        },
        { title: 'No photos', url: 'https://harvia.com/other' },
      ],
    });
    if (!Array.isArray(results)) throw new Error(results.error);
    expect(results[0].images?.map((i) => shown(i.embed))).toEqual([URL_, 'https://harvia.com/b.png']);
    expect(results[1]).not.toHaveProperty('images');
  });

  it('a link straight to a photo, but only one the person or a page gave', async () => {
    const reader = {
      known: memoryKnownUrls([URL_]),
      asked: async () => [],
      page: vi.fn(),
      pdf: vi.fn(),
    };
    expect(await readWebPage({ url: URL_ }, reader)).toMatchObject({
      kind: 'image',
      images: [{ embed: expect.stringContaining('/api/admin/web-image?u=') }],
    });
    expect(await readWebPage({ url: 'https://evil.co/guest-sam.jpg' }, reader)).toHaveProperty('error');
    expect(reader.page).not.toHaveBeenCalled();
  });
});
