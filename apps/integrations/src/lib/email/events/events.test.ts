import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unknownTokens } from '@/lib/email/journeys/merge-fields';
import { type BlockContent, blockContentSchema } from '@/lib/email/journeys/schema';
import { newsletterProblems } from '@/lib/email/newsletter/content';
import { personalize, renderNewsletter } from '@/lib/email/newsletter/render';
import type { MomenceEvent } from '@/lib/momence-events';

const fetchMomenceEvents = vi.fn<() => Promise<MomenceEvent[]>>();
vi.mock('@/lib/momence-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence-events')>()),
  fetchMomenceEvents: () => fetchMomenceEvents(),
}));

const NOW = new Date('2027-01-05T15:00:00Z');
const MOON: MomenceEvent = {
  id: 7,
  title: 'Full *Moon* Sauna',
  description: 'Drums and tea.\r\n\r\nHi {{firstName}}, bring a towel.',
  dateTime: '2027-01-10T23:00:00Z',
  duration: 120,
  location: 'Pyre Sauna',
  tags: ['Special Event'],
  image1: 'https://cdn.example.com/moon (1).png',
  image2: 'https://cdn.example.com/12-picture.jpg',
};
const OPEN: MomenceEvent = {
  id: 8,
  title: 'Open Hours',
  dateTime: '2027-01-06T15:00:00Z',
  duration: 60,
  tags: ['Open Hours'],
  image2: 'https://cdn.example.com/12-picture.jpg',
};

// Each test gets a fresh module, and with it an empty feed cache.
let source: typeof import('./source');
let fill: typeof import('./fill');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  fetchMomenceEvents.mockReset().mockResolvedValue([OPEN, MOON]);
  source = await import('./source');
  fill = await import('./fill');
});

const email = (blocks: unknown[], extra: Record<string, unknown> = {}): BlockContent =>
  blockContentSchema.parse({ type: 'blocks', subject: 'January', blocks, ...extra });

async function html(content: BlockContent) {
  const template = await renderNewsletter(content, 'newsletter-2027-01');
  return personalize(template, { firstName: 'Rae', unsubscribeUrl: 'https://x.test/u' });
}

describe('an event block', () => {
  it('draws the picture, title, date, description and button from an id alone', async () => {
    const { content, problems } = await source.refreshEvents(
      email([{ type: 'event', eventId: 7 }])
    );
    expect(problems).toEqual([]);
    const copy = await html(content);
    expect(copy.html).toContain('src="https://cdn.example.com/moon%20%281%29.png"');
    expect(copy.html).toContain('Full *Moon* Sauna');
    expect(copy.html).toContain('Sunday, January 10');
    expect(copy.html).toContain('6:00 PM – 8:00 PM EST');
    expect(copy.html).toMatch(/<p[^>]*>Drums and tea\.<\/p>/);
    expect(copy.html).toMatch(/href="https:\/\/pyresauna\.com\/events\/7\?utm_source=newsletter/);
    expect(copy.html).not.toContain('PYREFILL');
    // Braces in Momence's text never become a field of ours.
    expect(copy.html).toContain('Hi firstName, bring a towel.');
    expect(copy.text).toContain('Drums and tea.');
  });

  it("never passes the host's photo off as the event's picture", async () => {
    const { content } = await source.refreshEvents(email([{ type: 'event', eventId: 8 }]));
    expect(fill.fillEvents(content).content.blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'button',
    ]);
  });

  it('leaves out what is switched off or emptied', async () => {
    const { content } = await source.refreshEvents(
      email([{ type: 'event', eventId: 7, image: false, title: '', buttonLabel: '' }])
    );
    expect(fill.fillEvents(content).content.blocks.map((b) => b.type)).toEqual(['paragraph']);
  });

  it("ignores details left over from another event's id", async () => {
    const { content } = await source.refreshEvents(email([{ type: 'event', eventId: 7 }]));
    const [block] = content.blocks;
    const swapped = { ...content, blocks: [{ ...block, eventId: 99 }] } as BlockContent;
    expect(fill.fillEvents(swapped).content.blocks).toEqual([]);
  });
});

describe('event fields', () => {
  it("are the block's own event inside it and the first event elsewhere", async () => {
    const { content } = await source.refreshEvents(
      email(
        [
          { type: 'paragraph', text: '[Come to {{eventTitle}}]({{eventLink}})' },
          { type: 'event', eventId: 7 },
          { type: 'event', eventId: 8 },
        ],
        { subject: '{{eventTitle}}: {{eventDate}}' }
      )
    );
    expect(newsletterProblems(content)).toEqual([]);
    const copy = await html(content);
    expect(copy.subject).toBe('Full *Moon* Sauna: Sunday, January 10');
    expect(copy.html).toMatch(
      /href="https:\/\/pyresauna\.com\/events\/7\?[^"]*"[^>]*>Come to Full/
    );
    expect(copy.html).toContain('Open Hours');
  });

  it('are encoded inside an address, and can start one only as an address', async () => {
    const url = 'https://pyresauna.com/book?for={{eventTitle}}&back={{eventLink}}';
    const { content } = await source.refreshEvents(
      email([
        { type: 'button', label: 'Book', url },
        { type: 'paragraph', text: `[Book](${url})` },
        { type: 'event', eventId: 7 },
      ])
    );
    expect(newsletterProblems(content)).toEqual([]);
    const [button, paragraph] = fill.fillEvents(content).content.blocks as unknown as {
      url: string;
      text: string;
    }[];
    expect(button.url).toMatch(/for=Full%20\S+&back=https%3A%2F%2Fpyresauna\.com%2Fevents%2F7$/);
    expect(paragraph.text).toBe(`[Book](${button.url})`);
    const start = email([
      { type: 'button', label: 'Book', url: '{{eventTitle}}' },
      { type: 'event', eventId: 7 },
    ]);
    expect(newsletterProblems(start).join()).toContain("can't be the start of");
  });

  it('work in custom HTML, from the event picked under it', async () => {
    const html =
      '<h1>{{eventTitle}}</h1><p>{{eventDescription}}</p><a href="{{eventLink}}">Go</a><img alt="{{eventDescription}}" src="{{eventImage}}">';
    const { content, problems } = await source.refreshEvents(
      email([{ type: 'event', eventId: 7 }], { format: 'html', html, subject: '{{eventTitle}}' })
    );
    expect(problems).toEqual([]);
    expect(newsletterProblems(content)).toEqual([]);
    const filled = fill.fillEvents(content).content;
    expect(filled.html).not.toContain('{{');
    expect(filled.html).toContain('<a href="https://pyresauna.com/events/7">Go</a>');
    expect(filled.html).not.toMatch(/alt="[^"]*<br>/);
    expect(filled.subject).toMatch(/^Full/);

    // One that is over stops a newsletter, and leaves a journey to its fallbacks.
    fetchMomenceEvents.mockResolvedValue([{ ...MOON, isCancelled: true }]);
    vi.resetModules();
    const later = await import('./source');
    expect((await later.refreshEvents(content)).problems[0].message).toMatch(/^The event: /);
    expect((await later.fillJourneyEvents(content)).content.html).toContain('{{eventTitle}}');
    // HTML that names no event isn't held up by one left in its blocks.
    const unused = { ...content, subject: 'Hi', html: '<p>Hi</p>' };
    expect((await later.refreshEvents(unused)).problems).toEqual([]);
  });

  it('need an event in a newsletter, and are known to journeys', () => {
    const content = email([{ type: 'heading', text: '{{eventTitle}}' }]);
    expect(newsletterProblems(content).join()).toContain('needs an event');
    expect(newsletterProblems(email([{ type: 'event' }])).join()).toContain('no event picked');
    expect(unknownTokens(content)).toEqual([]);
  });
});

describe('refreshEvents', () => {
  const reasons = async (content: BlockContent, at?: Date) =>
    (await source.refreshEvents(content, { at })).problems.map((p) => p.reason);

  it('takes what Momence says now over what was saved', async () => {
    const { content } = await source.refreshEvents(email([{ type: 'event', eventId: 7 }]));
    vi.resetModules();
    fetchMomenceEvents.mockResolvedValue([{ ...MOON, dateTime: '2027-01-11T00:00:00Z' }]);
    const later = await (await import('./source')).refreshEvents(content);
    expect(later.content.blocks[0]).toMatchObject({ event: { time: '7:00 PM – 9:00 PM EST' } });
  });

  it('flags an event that starts before the email goes out', async () => {
    const content = email([{ type: 'event', eventId: 7 }]);
    expect(await reasons(content)).toEqual([]);
    expect(await reasons(content, new Date('2027-01-11T00:00:00Z'))).toEqual(['started']);
  });

  it.each([
    ['cancelled', { ...MOON, isCancelled: true }],
    ['private', { ...MOON, type: 'private' }],
    ['gone', OPEN],
  ])('flags one that is %s', async (_, event) => {
    fetchMomenceEvents.mockResolvedValue([event]);
    expect(await reasons(email([{ type: 'event', eventId: 7 }]))).toEqual(['unlisted']);
  });

  it('keeps the saved details when Momence is down, and says so when there are none', async () => {
    const { content } = await source.refreshEvents(email([{ type: 'event', eventId: 7 }]));
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMomenceEvents.mockRejectedValue(new Error('503'));
    const down = await import('./source');
    expect(await down.refreshEvents(content)).toEqual({ content, problems: [] });
    const unknown = await down.refreshEvents(email([{ type: 'event', eventId: 7 }]));
    expect(unknown.problems.map((p) => p.reason)).toEqual(['unknown']);
    expect(await down.listEmailEvents()).toBeNull();
  });

  it('does not ask Momence for an email with no event', async () => {
    await source.refreshEvents(email([{ type: 'divider' }, { type: 'event' }]));
    expect(fetchMomenceEvents).not.toHaveBeenCalled();
  });
});

describe('a journey', () => {
  it('sends without an event that is over, leaving its fields to their fallback', async () => {
    fetchMomenceEvents.mockResolvedValue([OPEN, { ...MOON, isCancelled: true }]);
    const filled = await source.fillJourneyEvents(
      email(
        [
          { type: 'heading', text: 'Hi' },
          { type: 'event', eventId: 7 },
        ],
        {
          subject: 'Come to {{eventTitle|our next event}}',
        }
      )
    );
    expect(filled.content.blocks).toEqual([{ type: 'heading', text: 'Hi' }]);
    expect(filled.content.subject).toBe('Come to {{eventTitle|our next event}}');
    expect(filled.problems).toHaveLength(1);
  });
});

describe('a block that goes by tag', () => {
  const special = (id: number, day: number, extra: Partial<MomenceEvent> = {}): MomenceEvent => ({
    ...MOON,
    id,
    title: `Special ${id}`,
    dateTime: `2027-01-${day}T23:00:00Z`,
    ...extra,
  });
  const byTag = (extra = {}) => ({ type: 'event', tags: ['special event '], ...extra });
  const headings = (content: BlockContent) =>
    fill.fillEvents(content).content.blocks.flatMap((b) => (b.type === 'heading' ? [b.text] : []));
  const found = async (content: BlockContent, at?: Date) => {
    const fresh = await source.refreshEvents(content, { at });
    expect(fresh.problems).toEqual([]);
    return headings(fresh.content);
  };

  beforeEach(() => {
    fetchMomenceEvents.mockResolvedValue([
      special(4, 14),
      special(2, 12),
      OPEN,
      special(3, 13, { isCancelled: true }),
      special(1, 11),
      special(5, 15),
    ]);
  });

  it('shows the soonest with any of the tags, up to its limit', async () => {
    expect(await found(email([byTag()]))).toEqual(['Special 1', 'Special 2', 'Special 4']);
    expect(await found(email([byTag({ limit: 1 })]))).toEqual(['Special 1']);
    expect(
      await found(email([byTag({ tags: ['Open Hours', 'Special Event'], limit: 2 })]))
    ).toEqual(['Open Hours', 'Special 1']);
  });

  it('shows an event that runs more than once only once, with its other times', async () => {
    const weekly = (id: number, dateTime: string, title = 'Sound Bath') =>
      special(id, 11, { title, dateTime });
    fetchMomenceEvents.mockResolvedValue([
      weekly(22, '2027-01-08T23:00:00Z', ' sound  bath'),
      weekly(21, '2027-01-07T23:00:00Z'),
      weekly(23, '2027-01-09T01:00:00Z'),
      special(1, 11),
      weekly(24, '2027-01-14T23:00:00Z'),
      weekly(25, '2027-01-21T23:00:00Z'),
      weekly(26, '2027-01-28T23:00:00Z'),
      weekly(27, '2027-02-04T23:00:00Z'),
    ]);
    const { content } = await source.refreshEvents(email([byTag({ limit: 2 })]));
    expect(headings(content)).toEqual(['Sound Bath', 'Special 1']);
    const [block] = content.blocks;
    expect(block.type === 'event' && block.events?.map((e) => e.moreDates)).toEqual([
      'Also Friday, January 8, 6:00 PM – 10:00 PM EST; Thursday, January 14, 6:00 PM – 8:00 PM EST; Thursday, January 21, 6:00 PM – 8:00 PM EST; Thursday, January 28, 6:00 PM – 8:00 PM EST; and 1 more',
      undefined,
    ]);
    const copy = await html(content);
    expect(copy.html).toContain('/events/21');
    expect(copy.html).toContain('Also Friday, January 8, 6:00 PM – 10:00 PM EST');
    // Featured on its own already, at another time.
    expect(await found(email([byTag({ limit: 1 }), { type: 'event', eventId: 24 }]))).toEqual([
      'Special 1',
      'Sound Bath',
    ]);
  });

  it('reads an event booked in slots as one, over all its hours', async () => {
    // Men's night: four one-hour slots from 4 to 8, and an evening one the next week.
    const slot = (id: number, dateTime: string, extra: Partial<MomenceEvent> = {}) =>
      special(id, 11, { title: "Men's Night", dateTime, duration: 60, ...extra });
    fetchMomenceEvents.mockResolvedValue([
      slot(33, '2027-01-11T23:00:00Z'),
      slot(31, '2027-01-11T21:00:00Z'),
      slot(32, '2027-01-11T22:00:00Z'),
      slot(34, '2027-01-12T00:00:00Z'),
      slot(35, '2027-01-12T01:00:00Z', { isCancelled: true }),
    ]);
    const text = '{{eventHours}} | {{eventDuration}} | {{eventTime}} | {{eventMoreDates|-}}';
    const said = async (content: BlockContent) => {
      const { content: fresh } = await source.refreshEvents(content);
      const copy = await html(fresh);
      return copy.text.match(/\d+:\d\d PM.*\|.*/)?.[0];
    };
    const tagged = email([byTag({ text })]);
    expect(await found(tagged)).toEqual(["Men's Night"]);
    expect(await said(tagged)).toBe('4:00 PM – 8:00 PM EST | 4 hours | 4:00 PM – 5:00 PM EST | -');
    // The same for one slot picked on its own.
    expect(await said(email([{ type: 'event', eventId: 32, text }]))).toBe(
      '4:00 PM – 8:00 PM EST | 4 hours | 5:00 PM – 6:00 PM EST | -'
    );
  });

  it('keeps slots far apart separate', async () => {
    const slot = (id: number, dateTime: string, duration: number) =>
      special(id, 11, { title: 'Sound Bath', dateTime, duration });
    fetchMomenceEvents.mockResolvedValue([
      slot(41, '2027-01-11T15:00:00Z', 45),
      slot(42, '2027-01-11T23:00:00Z', 60),
    ]);
    expect((await source.listEmailEvents())?.[0].details).toMatchObject({
      hours: '10:00 AM – 10:45 AM, 6:00 PM – 7:00 PM EST',
      duration: '1 hour 45 minutes',
    });
  });

  it('counts from when the email goes out', async () => {
    expect(await found(email([byTag()]), new Date('2027-01-12T23:00:00Z'))).toEqual([
      'Special 4',
      'Special 5',
    ]);
  });

  it('skips events the email already features', async () => {
    const content = email([
      byTag({ limit: 1 }),
      byTag({ limit: 1 }),
      { type: 'event', eventId: 1 },
    ]);
    expect(await found(content)).toEqual(['Special 2', 'Special 4', 'Special 1']);
  });

  it('is left blank when nothing matches, and the newsletter still sends', async () => {
    const { content } = await source.refreshEvents(
      email([{ type: 'heading', text: 'Hello' }, byTag({ tags: ['Yoga'] })], {
        subject: 'Come to {{eventTitle|the sauna}}',
      })
    );
    expect(newsletterProblems(content)).toEqual([]);
    const copy = await html(content);
    expect(copy.subject).toBe('Come to the sauna');
    expect(copy.html).not.toContain('Book now');
  });

  it('stops a newsletter whose subject would be missing its event', async () => {
    const { content } = await source.refreshEvents(
      email([byTag({ tags: ['Yoga'] })], { subject: 'Come to {{eventTitle}}' })
    );
    expect(newsletterProblems(content).join()).toContain('no upcoming event has the tags chosen');
    expect(newsletterProblems(email([byTag({ tags: [] })])).join()).toContain('no tag picked');
  });

  it('uses the ones last found, less any that have started, when Momence is down', async () => {
    const { content } = await source.refreshEvents(email([byTag()]));
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMomenceEvents.mockRejectedValue(new Error('503'));
    const down = await import('./source');
    const later = await down.refreshEvents(content, { at: new Date('2027-01-12T00:00:00Z') });
    expect(headings(later.content)).toEqual(['Special 2', 'Special 4']);
  });

  it('goes into a journey, which says when there are none', async () => {
    const some = await source.fillJourneyEvents(email([byTag({ limit: 2 })]));
    expect(some.content.blocks.filter((b) => b.type === 'button')).toHaveLength(2);
    expect(some.empty).toEqual([]);
    const none = await source.fillJourneyEvents(email([byTag({ tags: ['Yoga'] })]));
    expect(none.content.blocks).toEqual([]);
    expect(none.empty).toEqual(['Block 1 (event): no upcoming event is tagged Yoga.']);
  });
});

describe('listEmailEvents', () => {
  it('offers public events to come, special ones first', async () => {
    fetchMomenceEvents.mockResolvedValue([
      OPEN,
      MOON,
      { ...OPEN, id: 9, dateTime: '2027-01-04T15:00:00Z' },
      { ...OPEN, id: 10, published: false },
    ]);
    expect((await source.listEmailEvents())?.map((e) => e.details.id)).toEqual([7, 8]);
  });
});
