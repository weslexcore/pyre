import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PromptActions } from './PromptActions';

const render = (props: Partial<Parameters<typeof PromptActions>[0]> = {}) =>
  renderToStaticMarkup(
    <PromptActions
      question="When was the left tub last shocked?"
      canSave
      savedCommand={null}
      onSave={async () => null}
      revealed={false}
      {...props}
    />
  );

describe('PromptActions', () => {
  it('offers copy, save as command and save as routine as named icons', () => {
    const html = render();
    expect(html).toContain('aria-label="Copy"');
    expect(html).toContain('aria-label="Save as command"');
    expect(html).toContain('aria-label="Save as routine"');
    expect(html).toContain(
      'href="/admin/ask/routines?prompt=When%20was%20the%20left%20tub%20last%20shocked%3F"'
    );
    // Icons only: the names are not written out.
    expect(html.replace(/<[^>]+>/g, '')).toBe('');
  });

  it('only copies a question that has no answer yet', () => {
    const html = render({ canSave: false });
    expect(html).toContain('aria-label="Copy"');
    expect(html).not.toContain('Save as');
  });

  it('hides until hovered on a pointer device, and stays up once revealed', () => {
    expect(render()).toContain('md:opacity-0');
    expect(render()).toContain('[@media(hover:none)]:opacity-100');
    expect(render({ revealed: true })).not.toContain('md:opacity-0');
  });
});
