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
    expect(splitSources(prose)).toEqual({ body: prose, sources: [] });
    expect(splitSources('No sources here.')).toEqual({ body: 'No sources here.', sources: [] });
  });

  it('drops repeats and tolerates a line still being written', () => {
    const live = 'Answer.\n\n**Sources**\n- [A](/admin/sops/a)\n- [A](/admin/sops/a)\n- [B](/adm';
    expect(splitSources(live)).toEqual({
      body: 'Answer.',
      sources: [{ label: 'A', href: '/admin/sops/a' }],
    });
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
