import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ComposerField } from './ComposerField';

const render = (props: Partial<Parameters<typeof ComposerField>[0]> = {}) =>
  renderToStaticMarkup(
    <ComposerField value="" onChange={() => undefined} send={{ label: 'Comment' }} {...props} />
  );

describe('ComposerField', () => {
  it('names its send button and submits a form when given no click handler', () => {
    const html = render();
    expect(html).toContain('aria-label="Comment"');
    expect(html).toContain('type="submit"');
  });

  it('is a plain button when the host sends itself', () => {
    expect(render({ send: { label: 'Reply', onClick: () => undefined } })).toContain(
      'type="button"'
    );
  });

  it('draws tools before the send button and, on a tall field, at the bottom left', () => {
    const html = render({ start: <span>files</span>, end: <span>lock</span> });
    expect(html).toContain('files');
    expect(html.indexOf('lock')).toBeLessThan(html.indexOf('aria-label="Comment"'));
  });

  it('keeps a single line clear of a bottom-left tool', () => {
    const html = render({ size: 'line', start: <span>files</span> });
    expect(html).not.toContain('files');
    expect(html).toContain('rows="1"');
  });
});
