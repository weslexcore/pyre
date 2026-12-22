import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SwipeRow } from './SwipeRow';

describe('SwipeRow', () => {
  it('draws its content at rest, with no track until a drag', () => {
    const html = renderToStaticMarkup(
      <SwipeRow right={{ label: 'Resolve', tone: 'sage', run: () => undefined }}>
        <p>Cold plunge is warming up</p>
      </SwipeRow>
    );
    expect(html).toContain('Cold plunge is warming up');
    expect(html).toContain('data-swipe-row');
    expect(html).toContain('touch-pan-y');
    expect(html).not.toContain('Resolve');
  });
});
