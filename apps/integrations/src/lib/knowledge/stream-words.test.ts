import { describe, expect, it } from 'vitest';
import { rehypeStreamWords, STREAM_FADE_MS, STREAM_WORD_CLASS } from './stream-words';

const text = (value: string) => ({ type: 'text', value });
const fading = (value: string, age = 0) => ({
  type: 'element',
  tagName: 'span',
  properties: { className: [STREAM_WORD_CLASS], style: `animation-delay:-${age}ms` },
  children: [text(value)],
});
const settled = (value: string) => ({
  type: 'element',
  tagName: 'span',
  properties: {},
  children: [text(value)],
});
const paragraph = (...children: unknown[]) => ({
  type: 'root',
  children: [{ type: 'element', tagName: 'p', children }],
});

describe('rehypeStreamWords', () => {
  it('wraps words through nested elements, keeps spacing, and leaves code alone', () => {
    const tree = paragraph(
      text(' Add '),
      { type: 'element', tagName: 'strong', children: [text('two  cups')] },
      { type: 'element', tagName: 'code', children: [text('a b')] }
    );
    rehypeStreamWords({ arrivals: [], now: 1000 })(tree);
    expect(tree.children[0].children).toEqual([
      text(' '),
      fading('Add '),
      { type: 'element', tagName: 'strong', children: [fading('two  '), fading('cups')] },
      { type: 'element', tagName: 'code', children: [text('a b')] },
    ]);
  });

  it('carries a word’s fade on from its age, so a rebuilt element does not restart it', () => {
    const arrivals: number[] = [];
    rehypeStreamWords({ arrivals, now: 1000 })(paragraph(text('Shock the')));
    const later = paragraph(text('Shock the tub'));
    rehypeStreamWords({ arrivals, now: 1150 })(later);
    expect(later.children[0].children).toEqual([
      fading('Shock ', 150),
      fading('the ', 150),
      fading('tub', 0),
    ]);
    const done = paragraph(text('Shock the tub'));
    rehypeStreamWords({ arrivals, now: 1000 + STREAM_FADE_MS })(done);
    expect(done.children[0].children).toEqual([
      settled('Shock '),
      settled('the '),
      fading('tub', STREAM_FADE_MS - 150),
    ]);
  });
});
