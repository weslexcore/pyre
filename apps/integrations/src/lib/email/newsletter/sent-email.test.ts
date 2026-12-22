import { describe, expect, it } from 'vitest';
import { mayReadEmail, withoutLinks } from './sent-email';

describe('withoutLinks', () => {
  it('takes off where a link goes and leaves how it looks', () => {
    expect(
      withoutLinks(
        '<a class="b" href="https://x.test/unsubscribe?t=1&gt;2" style="color:red">Leave</a>'
      )
    ).toBe('<a class="b" style="color:red">Leave</a>');
    expect(withoutLinks("<A\nHREF='https://x.test'>x</A><area href=https://x.test>")).toBe(
      '<A>x</A><area>'
    );
  });

  it('is not fooled by a > inside another attribute', () => {
    expect(withoutLinks('<a title="a > b" href="https://x.test">x</a>')).toBe(
      '<a title="a > b">x</a>'
    );
  });

  it('keeps fonts, pictures and words about links', () => {
    const html =
      '<link href="https://f.test/a.css"><img src="https://i.test/a.png"><p>href="x"</p>';
    expect(withoutLinks(html)).toBe(html);
  });
});

describe('mayReadEmail', () => {
  it('keeps staff mail, and mail nobody has sorted, to admins', () => {
    for (const template of ['incident-reported', 'pyre-agent-email']) {
      expect(mayReadEmail(template, false)).toBe(false);
      expect(mayReadEmail(template, true)).toBe(true);
    }
    for (const template of ['newsletter', 'journey', 'confirmation']) {
      expect(mayReadEmail(template, false)).toBe(true);
    }
  });
});
