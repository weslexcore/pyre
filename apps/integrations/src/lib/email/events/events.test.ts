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
