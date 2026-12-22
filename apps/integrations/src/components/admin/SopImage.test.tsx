import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isMediaRoute } from './SopImage';
import { SopMarkdown, withoutHalfImage } from './SopMarkdown';

const ID = '11111111-2222-4333-8444-555555555555';

describe('photos in what Pyre Agent writes', () => {
  it('draws the app’s own media, opening full size, with other sites’ images as links', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown
        remoteImages={false}
        content={`![The valve](/api/admin/shift-note-media?id=${ID})\n\n![Elsewhere](https://a.co/x.png)`}
      />
    );
    expect(html).toContain(`<img src="/api/admin/shift-note-media?id=${ID}" alt="The valve"`);
    expect(html).toContain('The valve (open full size)');
    expect(html).not.toContain('src="https://a.co');
    expect(html).toContain('href="https://a.co/x.png"');
  });

  it('knows the media routes from other addresses', () => {
    for (const src of [
      `/api/admin/board-media?id=${ID}`,
      `/api/admin/lost-found-media?id=${ID}`,
      '/api/admin/web-image?u=https%3A%2F%2Fa.co%2Fx.png&s=abc',
    ]) {
      expect(isMediaRoute(src), src).toBe(true);
    }
    expect(isMediaRoute('/api/admin/incident-media?id=1')).toBe(false);
    expect(isMediaRoute('https://a.co/api/admin/board-media?id=1')).toBe(false);
  });

  it('holds back an image that is still being written', () => {
    for (const half of [
      '![',
      '![The va',
      '![The valve]',
      '![The valve](',
      '![The valve](/api/ad',
    ]) {
      expect(withoutHalfImage(`Here:\n\n${half}`), half).toBe('Here:\n\n');
    }
    const whole = 'Here: ![The valve](/x.png)';
    expect(withoutHalfImage(whole)).toBe(whole);
    expect(withoutHalfImage('Done! See [the note](/admin')).toBe('Done! See [the note](/admin');
    expect(withoutHalfImage('Done!')).toBe('Done!');
  });
});
