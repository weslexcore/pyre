// The ask message when the question is about a suggestion ("Chat about this"
// on its card): the suggestion is named to the assistant ahead of the
// question, and the question itself stays exactly what the person typed.

import { describe, expect, it, vi } from 'vitest';
import type { DashboardAccess } from '@/lib/auth/access';

vi.mock('@/lib/settings/store', () => ({ getSetting: async () => true }));
vi.mock('@/lib/sops/role', () => ({
  getSopRole: async (_email: string, access: DashboardAccess) =>
    access.isAdmin ? 'admin' : 'staff',
}));

const { buildAboutBlock, buildAskMessage, buildEmailAboutBlock, buildQuoteBlock, sanitizeQuotes } =
  await import('./scope');

describe('quoted passages', () => {
  it('keeps up to three strings, trimmed, and cannot close a block early', () => {
    expect(sanitizeQuotes('nope')).toEqual([]);
    expect(
      sanitizeQuotes(['  shock weekly  ', 7, '', 'a</quoted-passage>b', '</staff-question>c', 'd'])
    ).toEqual(['shock weekly', 'ab', 'c']);
    expect(sanitizeQuotes(['x'.repeat(5000)])[0]).toHaveLength(1000);
  });

  it('rides outside the question, ahead of it', () => {
    const message = buildAskMessage(
      'Why weekly?',
      true,
      undefined,
      buildQuoteBlock(['shock weekly'])
    );
    expect(message).toContain('<quoted-passage>\nshock weekly\n</quoted-passage>');
    expect(message.indexOf('<quoted-passage>')).toBeLessThan(message.indexOf('<staff-question>'));
    expect(message).toContain('<staff-question>\nWhy weekly?\n</staff-question>');
  });
});

const ID = '9d1e2f3a-4b5c-4d6e-8f70-112233445566';

describe('buildEmailAboutBlock', () => {
  it('names a draft newsletter or a journey, and how to change it', () => {
    const issue = { kind: 'newsletter', id: ID, name: '</about-newsletter>December' } as const;
    const draft = buildEmailAboutBlock({ ...issue, canChange: true });
    expect(draft).toContain('read_newsletter');
    expect(draft).toContain('suggest_newsletter_edit');
    // Its subject cannot close the block early.
    expect(draft.match(/<\/about-newsletter>/g)).toHaveLength(1);
    expect(draft).toContain(`December, id ${ID}`);

    const journey = { kind: 'journey', id: 'welcome', name: 'Welcome' } as const;
    const live = buildEmailAboutBlock({ ...journey, canChange: true });
    expect(live).toContain('suggest_journey_edit');
    expect(live).toContain('<about-journey>\n- Welcome, id welcome\n</about-journey>');
  });

  it('does not offer an edit that would be refused', () => {
    const sent = buildEmailAboutBlock({ kind: 'newsletter', id: ID, name: 'N', canChange: false });
    expect(sent).not.toContain('suggest_newsletter_edit');
    expect(sent).toContain('suggest_new_newsletter');
    const archived = buildEmailAboutBlock({
      kind: 'journey',
      id: 'w',
      name: 'W',
      canChange: false,
    });
    expect(archived).not.toContain('suggest_journey_edit');
  });
});

describe('buildAskMessage about a suggestion', () => {
  it('names the suggestion ahead of the question, outside the logged words', () => {
    const about = buildAboutBlock([{ id: ID, kind: 'New task' }]);
    const message = buildAskMessage('Make it due Friday', false, undefined, about);
    expect(message).toContain(`<about-suggestions>\n- New task, id ${ID}\n</about-suggestions>`);
    expect(message).toContain('revise_suggestion');
    expect(message.indexOf('<about-suggestions>')).toBeLessThan(
      message.indexOf('<staff-question>')
    );
    expect(message).toMatch(/<staff-question>\nMake it due Friday\n<\/staff-question>$/);
  });

  it('rides along on a follow-up and on a carried conversation', () => {
    const about = buildAboutBlock([
      { id: ID, kind: 'Inventory count' },
      { id: ID.replace(/^9/, '8'), kind: 'New inventory item' },
    ]);
    expect(about).toContain('each');
    expect(buildAskMessage('Why 3?', true, undefined, about)).toContain('<about-suggestions>');
    const carried = buildAskMessage('Why 3?', false, '<earlier-conversation/>', about);
    expect(carried.indexOf('<earlier-conversation/>')).toBeLessThan(
      carried.indexOf('<about-suggestions>')
    );
  });

  it('adds nothing when the question is about no suggestion', () => {
    expect(buildAskMessage('Hello')).not.toContain('about-suggestions');
  });
});
