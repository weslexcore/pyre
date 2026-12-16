// Static-markup render of the detail page header: the back link, title,
// summary and actions come out in order, the optional parts leave nothing
// behind when absent, and the row stacks on phones (the #386 guard).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DetailHeader } from './DetailHeader';

describe('DetailHeader', () => {
  it('renders the back link, title, summary and actions in order', () => {
    const html = renderToStaticMarkup(
      <DetailHeader
        back={{ href: '/admin/journeys', label: 'All journeys' }}
        title={<h2>Welcome series</h2>}
        meta={<p>Joined a membership</p>}
        actions={<button type="button">Pause</button>}
      />
    );
    expect(html).toContain('href="/admin/journeys"');
    expect(html).toContain('data-astro-prefetch');
    expect(html).toContain('<span aria-hidden="true">←</span>All journeys');

    const order = ['All journeys', 'Welcome series', 'Joined a membership', 'Pause'].map((text) =>
      html.indexOf(text)
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('leaves out the back link and the actions wrapper when not given', () => {
    const html = renderToStaticMarkup(<DetailHeader title={<h2>Lost scarf</h2>} />);
    expect(html).not.toContain('<a');
    // The row holds only the title block.
    expect(html).toBe(
      '<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div class="min-w-0 sm:flex-1"><h2>Lost scarf</h2></div></div>'
    );
  });

  it('stacks on phones and gives the title block the free width from sm up', () => {
    const html = renderToStaticMarkup(
      <DetailHeader title={<h2>Name</h2>} actions={<button type="button">Edit</button>} />
    );
    const row = html.match(/^<div class="([^"]+)"/)?.[1].split(' ') ?? [];
    expect(row).toEqual(expect.arrayContaining(['flex', 'flex-col', 'sm:flex-row']));
    expect(row).not.toContain('flex-wrap');
    const titleBlock = html.match(/^<div[^>]*><div class="([^"]+)"/)?.[1].split(' ') ?? [];
    expect(titleBlock).toEqual(expect.arrayContaining(['min-w-0', 'sm:flex-1']));
  });
});
