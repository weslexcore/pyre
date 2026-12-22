import { describe, expect, it } from 'vitest';
import { fillContent } from './journeys/merge-fields';
import { type BlockContent, blockContentSchema, eventBlockSchema } from './journeys/schema';
import { buildBatch } from './newsletter/batch';
import { newsletterProblems } from './newsletter/content';
import { NewsletterContentError, renderNewsletter } from './newsletter/render';
import { withoutTokens } from './newsletter/sent-email';
import { markdownToPlain, toPlainContent } from './plain-text';
import { composeEmail } from './templates/render';

const content = (over: Partial<BlockContent>): BlockContent => ({
  type: 'blocks',
  subject: 'December',
  preview: '',
  background: 'clouds',
  blocks: [],
  ...over,
});
const event = eventBlockSchema.parse({
  type: 'event',
  eventId: 7,
  event: {
    id: 7,
    title: 'Full *Moon*',
    description: 'Drums.\n\nTea.',
    startsAt: '2026-12-30T23:00:00Z',
    date: 'Wednesday, December 30',
    time: '6:00 PM',
    location: 'Pyre',
    url: 'https://pyresauna.com/events/7',
    imageUrl: 'https://img.example/moon.png',
  },
});

const copyFor = async (issue: BlockContent, firstName = 'Rae') =>
  buildBatch(
    await renderNewsletter(issue, 'newsletter-2026-12'),
    [{ email: 'rae@example.com', firstName, unsubscribeUrl: 'https://pyre.example/u?token=a&b=1' }],
    { from: 'Pyre <hello@pyresauna.com>', campaign: 'newsletter-2026-12' }
  )[0].payload as { html?: string; text?: string };

describe('a plain text email', () => {
  it('goes out as typed, with no HTML, and the footer the law asks for', async () => {
    const { html, text } = await copyFor(
      content({
        format: 'plain',
        blocks: [
          {
            type: 'paragraph',
            text: 'Hi {{firstName|there}},\n**not bold** & <3\nSee https://pyresauna.com/events.',
          },
        ],
      })
    );
    expect(html).toBeUndefined();
    expect(text).toBe(
      [
        'Hi Rae,\n**not bold** & <3',
        'See https://pyresauna.com/events?utm_source=newsletter&utm_medium=email&utm_campaign=newsletter-2026-12.',
        '',
        '--',
        'Pyre LLC, 1000 Westover Hills Blvd. Richmond, VA 23225 USA',
        'Unsubscribe: https://pyre.example/u?token=a&b=1',
      ].join('\n')
    );
  });

  it('writes an event out, without its picture or Markdown', async () => {
    const { text } = await copyFor(content({ format: 'plain', blocks: [event] }));
    expect(text).toContain('Full *Moon*\n\nWednesday, December 30\n6:00 PM\n\nDrums.\n\nTea.');
    expect(text).toContain('Book now: https://pyresauna.com/events/7?utm_source=newsletter');
    expect(text).not.toContain('moon.png');
  });

  it('writes out each event found by tag', async () => {
    const found = event.event as NonNullable<typeof event.event>;
    const tagged = {
      ...event,
      eventId: null,
      event: undefined,
      tags: ['Special Event'],
      events: [
        found,
        { ...found, id: 8, title: 'Solstice', url: 'https://pyresauna.com/events/8' },
      ],
    };
    const { text } = await copyFor(content({ format: 'plain', blocks: [tagged] }));
    expect(text).toMatch(/Full \*Moon\*[\s\S]*events\/7\?utm[\s\S]*Solstice[\s\S]*events\/8\?utm/);
    expect(toPlainContent(content({ blocks: [tagged] })).blocks).toMatchObject([
      { type: 'event', tags: ['Special Event'] },
    ]);
  });

  it('is made from a designed one, keeping its words, links and events', () => {
    const plain = toPlainContent(
      content({
        preview: 'Gone',
        blocks: [
          { type: 'heading', text: 'Hi {{firstName|there}}' },
          { type: 'paragraph', text: 'New **evening** [sessions](https://pyresauna.com/events).' },
          { type: 'list', items: ['One', '*Two*', ''] },
          event,
          { type: 'signoff', text: 'Wes + Julien' },
        ],
      })
    );
    expect(plain).toMatchObject({ format: 'plain', preview: '' });
    expect(plain.blocks.map((b) => ('text' in b ? b.text : b.type))).toEqual([
      'Hi {{firstName|there}}\n\nNew evening sessions (https://pyresauna.com/events).\n\n- One\n- Two',
      '{{eventDate}}\n{{eventHours}}\n{{eventMoreDates}}\n\n{{eventDescription}}',
      'Wes + Julien',
    ]);
  });

  it('leaves words that only look like Markdown alone', () => {
    const text = 'snake_case_name, 2 * 3 * 4, {{first_name}} and https://x.co/a_b_c';
    expect(markdownToPlain(text)).toBe(text);
  });

  it('is refused empty', () => {
    const empty = content({ format: 'plain', blocks: [{ type: 'paragraph', text: ' ' }] });
    expect(newsletterProblems(empty)).toEqual(['The newsletter has no content yet.']);
  });
});

describe('a custom HTML email', () => {
  const page = (body: string) => `<html><body class="x">${body}</body></html>`;

  it('goes out as written, with names escaped, links tagged and the footer added', async () => {
    const { html, text } = await copyFor(
      content({
        format: 'html',
        preview: 'Look inside',
        html: page(
          '<h1>Hi {{firstName|there}}</h1><a class="b" href="https://pyresauna.com/events?a=1&amp;b=2">Go</a><a href="https://other.example/x">Else</a>'
        ),
      }),
      'R<b>ae'
    );
    expect(html).toContain('<h1>Hi R&lt;b&gt;ae</h1>');
    expect(html).toContain(
      'href="https://pyresauna.com/events?a=1&amp;b=2&amp;utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=newsletter-2026-12&amp;utm_content=events"'
    );
    expect(html).toContain('<a href="https://other.example/x">Else</a>');
    expect(html).toMatch(/<body class="x"><div style="display:none[^>]*>Look inside<\/div>/);
    expect(html).toMatch(
      /1000 Westover[\s\S]*href="https:\/\/pyre.example\/u\?token=a&amp;b=1"[\s\S]*<\/body>/
    );
    expect(text).toContain('https://pyre.example/u?token=a&b=1');
  });

  it('is refused with scripts, a name in a link, an event field, or nothing in it', async () => {
    for (const html of [
      '<script>x</script>',
      '<p onclick="x()">Hi</p>',
      '<a href="javascript:x()">Hi</a>',
      '<iframe src="https://x.co"></iframe>',
    ]) {
      expect(blockContentSchema.safeParse(content({ format: 'html', html })).success).toBe(false);
    }
    expect(
      blockContentSchema.safeParse(content({ format: 'html', html: '<p>Sale on = now</p>' }))
        .success
    ).toBe(true);
    const link = content({ format: 'html', html: '<a href="https://x.co/{{firstName|a}}">Hi</a>' });
    await expect(renderNewsletter(link, 'c')).rejects.toThrow(NewsletterContentError);
    const field = content({ format: 'html', html: '<p>{{eventTitle}}</p>', blocks: [event] });
    expect(newsletterProblems(field).join()).toContain('has no Event block');
    expect(newsletterProblems(content({ format: 'html', html: ' ' }))).toHaveLength(1);
  });

  it('does not wait on fields or events left in the blocks it replaced', () => {
    const issue = content({
      format: 'html',
      html: '<p>Hi {{firstName|there}}</p>',
      blocks: [{ type: 'paragraph', text: '{{creditsLeft}}' }],
    });
    expect(newsletterProblems(issue)).toEqual([]);
    const filled = fillContent(issue, { firstName: 'A & B' });
    expect(filled.missing).toEqual([]);
    expect(filled.content.html).toBe('<p>Hi A &amp; B</p>');
  });
});

describe('a journey email', () => {
  const props = {
    firstName: 'Rae',
    subject: 'Hi',
    preview: '',
    background: 'trees',
    campaign: 'welcome',
    stepKey: 'first',
    unsubscribeUrl: 'https://pyre.example/u?token=a',
  };

  it('is sent in the format it was written in', async () => {
    const plain = await composeEmail('journey', {
      ...props,
      format: 'plain',
      blocks: [{ type: 'paragraph', text: 'Book: https://momence.com/m/1' }],
    });
    expect(plain.plainText).toContain('utm_campaign=welcome&utm_content=first');
    expect(plain.plainText).toContain('Unsubscribe: https://pyre.example/u?token=a');

    const custom = await composeEmail('journey', {
      ...props,
      format: 'html',
      html: '<p>Hello</p>',
      blocks: [],
    });
    expect(custom.plainText).toBeUndefined();
    expect(custom.html).toMatch(/^<p>Hello<\/p>[\s\S]*href="https:\/\/pyre.example\/u\?token=a"/);
  });
});

it('a kept copy shows no one else the link that unsubscribes its reader', () => {
  expect(withoutTokens('Unsubscribe: https://pyre.example/u?token=abc.def\nBye')).toBe(
    'Unsubscribe: https://pyre.example/u\nBye'
  );
});
