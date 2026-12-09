import { describe, expect, it } from 'vitest';
import type { BlockContent } from '@/lib/email/journeys/schema';
import {
  hasPlaceholderInAddress,
  newsletterProblems,
  toTemplateContent,
  UNSUBSCRIBE_PLACEHOLDER,
} from './content';
import { NewsletterContentError, personalize, renderNewsletter } from './render';

const content = (over: Partial<BlockContent> = {}): BlockContent => ({
  type: 'blocks',
  subject: 'December at Pyre',
  preview: 'What is on this month',
  background: 'clouds',
  blocks: [
    { type: 'heading', text: 'Hi {{firstName|there}}' },
    {
      type: 'paragraph',
      text: 'New **evening** sessions, [see them](https://pyresauna.com/events).',
    },
    {
      type: 'button',
      label: 'Book now',
      url: 'https://momence.com/m/1',
      color: 'red',
      style: 'filled',
      fullWidth: false,
    },
  ],
  ...over,
});

describe('newsletterProblems', () => {
  it('accepts firstName with a fallback, in the body and the subject', () => {
    expect(newsletterProblems(content())).toEqual([]);
    expect(newsletterProblems(content({ subject: '{{firstName|Friend}}, December' }))).toEqual([]);
  });

  it('refuses fields only a journey can fill', () => {
    const problems = newsletterProblems(
      content({ blocks: [{ type: 'paragraph', text: 'You have {{creditsLeft|some}} credits' }] })
    );
    expect(problems.join(' ')).toMatch(/only works in journeys/);
  });

  it('wants a fallback for the first name', () => {
    const problems = newsletterProblems(
      content({ blocks: [{ type: 'heading', text: 'Hi {{firstName}}' }] })
    );
    expect(problems.join(' ')).toMatch(/needs a fallback/);
  });

  it('keeps fields out of link and image addresses', () => {
    const problems = newsletterProblems(
      content({
        blocks: [
          {
            type: 'button',
            label: 'Go',
            url: 'https://pyresauna.com/?n={{firstName|x}}',
            color: 'red',
            style: 'filled',
            fullWidth: false,
          },
        ],
      })
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("can't go in");
  });

  it('keeps fields out of addresses written in Markdown text', () => {
    const texts = [
      'Hi {{firstName|there}}, [see you](https://pyresauna.com/?n={{firstName|x}}).',
      '![photo](https://example.com/{{firstName|x}}.jpg)',
      'Visit <https://pyresauna.com/?n={{firstName|x}}>',
      'Visit https://pyresauna.com/?n={{firstName|x}} today',
      '[see you][1]\n\n[1]: https://pyresauna.com/?n={{firstName|x}}',
    ];
    for (const text of texts) {
      for (const block of [
        { type: 'paragraph' as const, text },
        { type: 'signoff' as const, text },
        { type: 'list' as const, items: [text] },
      ]) {
        const problems = newsletterProblems(content({ blocks: [block] }));
        expect(problems.join(' '), `${block.type}: ${text}`).toContain("can't go in");
      }
    }
    // A field written with spaces is the same field: it must not cut the
    // address short and slip past. Nor may a space earlier in an address in
    // angle brackets.
    const spaced = [
      '[Book](<https://pyresauna.com/events?name={{ firstName|friend }}>)',
      '[Book](<https://pyresauna.com/events?name={{firstName|my friend}}>)',
      '[Book](https://pyresauna.com/events?name={{ firstName | friend }})',
      '[Book](<https://pyresauna.com/our events?name={{firstName|friend}}>)',
      '![photo](<https://example.com/{{ firstName|x }}.jpg>)',
      'Visit <https://pyresauna.com/?n={{ firstName|x }}>',
      'Visit https://pyresauna.com/?n={{ firstName|x }} today',
      '[see you][1]\n\n[1]: <https://pyresauna.com/our events?n={{ firstName|x }}>',
      '[see you][1]\n\n[1]: https://pyresauna.com/?n={{ firstName|x }}',
    ];
    for (const text of spaced) {
      const problems = newsletterProblems(content({ blocks: [{ type: 'paragraph', text }] }));
      expect(problems.join(' '), text).toContain("can't go in");
    }
    // The name in a link's text is fine.
    expect(
      newsletterProblems(
        content({
          blocks: [{ type: 'paragraph', text: '[Hi {{firstName|there}}](https://pyresauna.com)' }],
        })
      )
    ).toEqual([]);
  });

  it('refuses an empty newsletter, a missing subject and unknown fields', () => {
    expect(newsletterProblems(content({ blocks: [] }))).toEqual([
      'The newsletter has no content yet.',
    ]);
    expect(newsletterProblems(content({ subject: ' ' }))).toEqual([
      'The newsletter needs a subject.',
    ]);
    expect(
      newsletterProblems(content({ blocks: [{ type: 'paragraph', text: '{{nickname|x}}' }] }))[0]
    ).toMatch(/not a merge field/);
  });
});

describe('toTemplateContent', () => {
  it('turns merge fields into placeholders, subject included', () => {
    const out = toTemplateContent(content({ subject: '{{firstName|Friend}}, hi' }));
    expect(out.blocks[0]).toEqual({ type: 'heading', text: 'Hi {{{first_name|there}}}' });
    expect(out.subject).toBe('{{{first_name|Friend}}}, hi');
  });
});

const recipient = { firstName: 'Ana', unsubscribeUrl: 'https://example.com/unsub?token=a.b&x=1' };

describe('renderNewsletter', () => {
  it('lines up headings and text as each block asks', async () => {
    const out = await renderNewsletter(
      content({
        blocks: [
          { type: 'heading', text: 'Centered heading', align: 'center' },
          { type: 'paragraph', text: 'Right text\n\n## Right subheading', align: 'right' },
          { type: 'paragraph', text: 'Justified text', align: 'justify' },
          { type: 'paragraph', text: 'Plain text' },
        ],
      }),
      'newsletter-2026-12'
    );
    const styleOf = (inner: string) =>
      out.html.match(new RegExp(`<p[^>]*style="([^"]*)"[^>]*>${inner}`))?.[1] ?? '';
    expect(styleOf('Centered heading')).toContain('text-align:center');
    expect(styleOf('Right text')).toContain('text-align:right');
    expect(styleOf('Right subheading')).toContain('text-align:right');
    expect(styleOf('Justified text')).toContain('text-align:justify');
    expect(styleOf('Plain text')).not.toContain('text-align');
  });

  it("shows Pyre's logo unless told otherwise", async () => {
    const pyre = await renderNewsletter(content(), 'newsletter-2026-12');
    expect(pyre.html).toContain('logo-header-creme.png');

    const own = 'https://example.supabase.co/storage/v1/object/public/email-media/2026-11/a.png';
    const custom = await renderNewsletter(content({ logo: own }), 'newsletter-2026-12');
    expect(custom.html).toContain(own);
    expect(custom.html).not.toContain('logo-header-creme.png');

    const none = await renderNewsletter(content({ logo: 'none' }), 'newsletter-2026-12');
    expect(none.html).not.toContain('logo-header-creme.png');
    expect(none.html).not.toContain('alt="Pyre"');
  });

  it('renders once with placeholders, the address and newsletter UTMs', async () => {
    const out = await renderNewsletter(content(), 'newsletter-2026-12');
    expect(out.html).toContain('Hi {{{first_name|there}}}');
    expect(out.html).toContain(`href="${UNSUBSCRIBE_PLACEHOLDER}"`);
    expect(out.text).toContain(UNSUBSCRIBE_PLACEHOLDER);
    expect(out.html).toContain('1000 Westover Hills Blvd.');
    expect(out.html).toContain('utm_source=newsletter');
    expect(out.html).toContain('utm_campaign=newsletter-2026-12');
    expect(out.html).not.toContain('utm_source=lifecycle');
    expect(out.html).toContain('<strong>evening</strong>');
    expect(out.subject).toBe('December at Pyre');
  });

  it('refuses content with problems', async () => {
    await expect(
      renderNewsletter(content({ blocks: [] }), 'newsletter-2026-12')
    ).rejects.toBeInstanceOf(NewsletterContentError);
  });

  it('never renders a name placeholder into a link, whatever the Markdown check made of it', async () => {
    const text = '[Book](<https://pyresauna.com/events?name={{ firstName|friend }}>)';
    const blocks: BlockContent['blocks'] = [{ type: 'paragraph', text }];
    await expect(
      renderNewsletter(content({ blocks }), 'newsletter-2026-12')
    ).rejects.toBeInstanceOf(NewsletterContentError);

    // The renderer itself is the second check. The preview renders problem
    // content as written, which shows what the send would have put in the
    // link: an encoded placeholder no name is ever filled into.
    const preview = await renderNewsletter(content({ blocks }), 'newsletter-2026-12', {
      allowProblems: true,
    });
    expect(preview.html).toMatch(/href="[^"]*%7B%7B%7Bfirst_name/);
    expect(hasPlaceholderInAddress(preview.html)).toBe(true);
    expect(hasPlaceholderInAddress('<a href="https://x.test/?n={{{first_name|x}}}">x</a>')).toBe(
      true
    );
    // The same placeholder in the text of a link is where it belongs.
    const fine = await renderNewsletter(
      content({
        blocks: [{ type: 'paragraph', text: '[Hi {{ firstName|there }}](https://pyresauna.com)' }],
      }),
      'newsletter-2026-12'
    );
    expect(hasPlaceholderInAddress(fine.html)).toBe(false);
    expect(fine.html).toContain('{{{first_name|there}}}');
  });
});

describe('personalize', () => {
  it('fills in the name and that person’s unsubscribe link', async () => {
    const template = await renderNewsletter(
      content({ subject: '{{firstName|Friend}}, December' }),
      'newsletter-2026-12'
    );
    const copy = personalize(template, recipient);
    expect(copy.subject).toBe('Ana, December');
    expect(copy.html).toContain('Hi Ana');
    expect(copy.html).toContain('href="https://example.com/unsub?token=a.b&amp;x=1"');
    expect(copy.text).toContain('https://example.com/unsub?token=a.b&x=1');
    expect(copy.html).not.toContain('{{{');
    expect(copy.text).not.toContain('{{{');
  });

  it('uses the fallback without a name, and escapes a name for HTML', async () => {
    const template = await renderNewsletter(
      content({
        blocks: [
          { type: 'paragraph', text: '{{firstName|friend}} and {{firstName|pal}}, welcome back.' },
        ],
      }),
      'newsletter-2026-12'
    );
    expect(personalize(template, { unsubscribeUrl: 'https://u' }).html).toContain(
      'friend and pal, welcome back.'
    );
    const html = personalize(template, {
      firstName: ' <b>Jo</b>\n ',
      unsubscribeUrl: 'https://u',
    }).html;
    expect(html).toContain('&lt;b&gt;Jo&lt;/b&gt; and &lt;b&gt;Jo&lt;/b&gt;');
    expect(html).not.toContain('<b>Jo</b>');
  });

  it('survives a name that looks like a placeholder', async () => {
    const template = await renderNewsletter(content(), 'newsletter-2026-12');
    for (const firstName of ['{{{first_name|x}}}', '{{{first_name|', '{{{UNSUBSCRIBE_URL}}}']) {
      const copy = personalize(template, { firstName, unsubscribeUrl: 'https://u' });
      expect(copy.html).not.toContain('{{{');
      expect(copy.text).not.toContain('{{{');
    }
  });
});
