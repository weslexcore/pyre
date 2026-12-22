import { describe, expect, it } from 'vitest';
import { speechPieces, toSpeech } from '@/lib/voice/speakable';
import { shortSourceLabel, splitSources } from './answer-sources';

const ANSWER = `The sauna runs at 190°F on weekdays.

**Sources**
- [Opening checklist](/admin/sops/opening-checklist#heat)
- [Heater manual](https://example.com/manual.pdf)`;

describe('splitSources', () => {
  it('takes the closing Sources list off the answer', () => {
    expect(splitSources(ANSWER)).toEqual({
      body: 'The sauna runs at 190°F on weekdays.',
      sources: [
        { label: 'Opening checklist', href: '/admin/sops/opening-checklist#heat' },
        { label: 'Heater manual', href: 'https://example.com/manual.pdf' },
      ],
      links: [],
    });
  });

  it('reads the other ways a heading is written', () => {
    for (const heading of ['Sources:', '## Sources', '**Sources:**', 'Sources used']) {
      const { sources } = splitSources(`Answer.\n\n${heading}\n1. [A](/admin/sops/a)`);
      expect(sources, heading).toEqual([{ label: 'A', href: '/admin/sops/a' }]);
    }
  });

  it('leaves an answer alone when the list is not only links, or has no heading', () => {
    const prose = 'Answer.\n\n**Sources**\nThe checklist and the manual.';
    expect(splitSources(prose)).toEqual({ body: prose, sources: [], links: [] });
    expect(splitSources('No sources here.')).toEqual({
      body: 'No sources here.',
      sources: [],
      links: [],
    });
  });

  it('drops repeats and tolerates a line still being written', () => {
    const live = 'Answer.\n\n**Sources**\n- [A](/admin/sops/a)\n- [A](/admin/sops/a)\n- [B](/adm';
    expect(splitSources(live)).toEqual({
      body: 'Answer.',
      sources: [{ label: 'A', href: '/admin/sops/a' }],
      links: [],
    });
  });
});

describe('links to what was just done', () => {
  const TASK = '/admin/boards/ops?card=1';

  it('takes a closing link line, or a link after the last sentence, off as a chip', () => {
    expect(splitSources(`Created **Restock towels** on Ops.\n\n[Open task](${TASK})`)).toEqual({
      body: 'Created **Restock towels** on Ops.',
      sources: [],
      links: [{ label: 'Open task', href: TASK }],
    });
    for (const end of [
      `Created it. [Open task](${TASK})`,
      `Created it. → [Open task](${TASK})`,
      `Created it — [Open task](${TASK})`,
    ]) {
      expect(splitSources(end), end).toMatchObject({
        body: expect.stringMatching(/^Created it\.?$/),
        links: [{ label: 'Open task', href: TASK }],
      });
    }
  });

  it('comes before the Sources list, and both are taken', () => {
    const { body, sources, links } = splitSources(
      `Counted 12 towels.\n[View inventory](/admin/inventory)\n\n**Sources**\n- [Towels](/admin/sops/towels)`
    );
    expect(body).toBe('Counted 12 towels.');
    expect(links).toEqual([{ label: 'View inventory', href: '/admin/inventory' }]);
    expect(sources).toEqual([{ label: 'Towels', href: '/admin/sops/towels' }]);
  });

  it('leaves links that are the answer, or part of a sentence', () => {
    for (const answer of [
      'Overdue:\n- [Restock towels](/a)\n- [Shock the tub](/b)',
      'It was shocked on Monday. See [the log](/admin/water).',
      'Ask [Sam](/admin/staff/sam) about it',
      `[Open task](${TASK})`,
    ]) {
      expect(splitSources(answer), answer).toEqual({ body: answer, sources: [], links: [] });
    }
  });

  it('is never said', () => {
    expect(toSpeech(`Created the task Restock towels.\n\n[Open task](${TASK})`)).toBe(
      'Created the task Restock towels.'
    );
    expect(speechPieces(`Done. [Open task](${TASK})`)).toEqual(['Done.']);
    // Not at the end either: a link that only says where to go is not words.
    expect(toSpeech(`[Open the task](${TASK}) to add photos.`)).toBe('to add photos.');
  });
});

describe('shortSourceLabel', () => {
  it('keeps short titles and cuts long ones near 20 characters', () => {
    expect(shortSourceLabel('Opening checklist')).toBe('Opening checklist');
    expect(shortSourceLabel('Opening checklist for the front desk')).toBe('Opening checklist…');
    expect(shortSourceLabel('Supercalifragilisticexpialidocious')).toBe('Supercalifragilistic…');
    expect(shortSourceLabel('Heater manual, section 4: water')).toBe('Heater manual…');
  });
});

describe('sources are never said', () => {
  it('leaves the list out of speech', () => {
    expect(toSpeech(ANSWER)).toBe('The sauna runs at 190°F on weekdays.');
    expect(speechPieces(ANSWER).join(' ')).not.toMatch(/checklist|manual/i);
  });
});
