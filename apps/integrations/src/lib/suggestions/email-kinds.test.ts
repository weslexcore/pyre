// The customer-email suggestion kinds: their shape checks (through the same
// parsePayload every kind goes through), their one-line descriptions, who
// decides them, and the step-by-step account of a journey edit the card shows.

import { describe, expect, it } from 'vitest';
import { definitionSchema } from '@/lib/email/journeys/schema';
import { canDecideSuggestion, decidableKinds } from '@/lib/pyre-agent/suggestions';
import { contentChanges, journeyLevelChanges, journeyStepChanges } from './email-kinds';
import { describeSuggestion, KIND_LABELS, parsePayload, SUGGESTION_KINDS } from './types';

const content = (subject: string, text = 'Hi {{firstName|there}}') => ({
  type: 'blocks' as const,
  subject,
  preview: '',
  blocks: [{ type: 'paragraph' as const, text }],
});
const step = (key: string, subject: string, extra: Record<string, unknown> = {}) => ({
  key,
  name: `Step ${key}`,
  timing: { anchor: 'previous', offsetHours: 24 },
  content: content(subject),
  ...extra,
});
const definition = (steps: unknown[], extra: Record<string, unknown> = {}) =>
  definitionSchema.parse({ trigger: { type: 'manual' }, steps, ...extra });

const DEF = definition([step('hello', 'Welcome'), step('nudge', 'Still thinking?')]);

describe('the email kinds', () => {
  it('are suggestion kinds with labels', () => {
    for (const kind of [
      'journey.create',
      'journey.edit',
      'newsletter.create',
      'newsletter.edit',
      'campaign.create',
      'campaign.edit',
    ] as const) {
      expect(SUGGESTION_KINDS).toContain(kind);
      expect(KIND_LABELS[kind]).toBeTruthy();
    }
  });
});

describe('parsePayload journey.edit', () => {
  it('reads the definition, revision and what it replaces', () => {
    const parsed = parsePayload('journey.edit', {
      journeyId: 'welcome',
      baseRevision: 3,
      name: 'Welcome',
      definition: DEF,
      note: 'Shorter subject',
      previousName: 'Welcome',
      previousDefinition: DEF,
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.baseRevision).toBe(3);
      expect(parsed.value.definition.steps).toHaveLength(2);
      expect(parsed.value.previousDefinition?.steps).toHaveLength(2);
    }
  });

  it('names the field a bad definition gets wrong, so the agent can fix it', () => {
    const bad = parsePayload('journey.edit', {
      journeyId: 'welcome',
      baseRevision: 3,
      definition: { trigger: { type: 'manual' }, steps: [{ key: 'Bad Key' }] },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/^definition is not valid: steps\.0\./);
    expect(parsePayload('journey.edit', { journeyId: 'welcome', definition: DEF }).ok).toBe(false);
    expect(
      parsePayload('journey.edit', { journeyId: 'Not An Id', baseRevision: 1, definition: DEF }).ok
    ).toBe(false);
  });
});

describe('parsePayload journey.create', () => {
  it('needs an id, a name and a valid definition', () => {
    expect(
      parsePayload('journey.create', { id: 'Lapsed-Back', name: 'Lapsed', definition: DEF })
    ).toMatchObject({
      ok: true,
      value: { id: 'lapsed-back', name: 'Lapsed' },
    });
    expect(parsePayload('journey.create', { id: 'x', name: 'Lapsed', definition: DEF }).ok).toBe(
      false
    );
    expect(parsePayload('journey.create', { id: 'lapsed', name: '', definition: DEF }).ok).toBe(
      false
    );
  });

  it('takes a mailing-list trigger', () => {
    const def = definition([step('hello', 'Welcome to Pyre')], {
      trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: ['promo_popup'] },
    });
    expect(
      parsePayload('journey.create', { id: 'welcome-2', name: 'Welcome', definition: def }).ok
    ).toBe(true);
  });
});

describe('parsePayload newsletter kinds', () => {
  it('reads a draft with its campaign slug and list', () => {
    expect(
      parsePayload('newsletter.create', {
        campaign: 'Newsletter-2026-12',
        content: content('December at Pyre'),
      })
    ).toMatchObject({ ok: true, value: { campaign: 'newsletter-2026-12', list: 'newsletter' } });
    expect(
      parsePayload('newsletter.create', { campaign: 'bad slug!', content: content('x') }).ok
    ).toBe(false);
    expect(
      parsePayload('newsletter.create', { campaign: 'n', list: 'everyone', content: content('x') })
        .ok
    ).toBe(false);
  });

  it('needs the issue id for an edit', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(
      parsePayload('newsletter.edit', {
        newsletterId: id,
        baseUpdatedAt: '2026-12-02T00:00:00Z',
        campaign: 'newsletter-2026-12',
        content: content('December at Pyre'),
        previousContent: content('December'),
      })
    ).toMatchObject({
      ok: true,
      value: { newsletterId: id, previousContent: { subject: 'December' } },
    });
    expect(parsePayload('newsletter.edit', { campaign: 'n', content: content('x') }).ok).toBe(
      false
    );
  });
});

describe('parsePayload campaign kinds', () => {
  const fields = {
    name: 'Holiday gift cards',
    type: 'sale',
    destination: { kind: 'home', value: '' },
    startsAt: '2026-12-01',
    endsAt: '2026-12-24',
    notes: '',
    goals: [{ metric: 'purchases', target: 40 }],
  };

  it('reads a new campaign and its links', () => {
    expect(
      parsePayload('campaign.create', {
        fields,
        links: [{ placementKey: 'instagram-bio', variant: '' }],
      })
    ).toMatchObject({
      ok: true,
      value: { fields: { name: 'Holiday gift cards' }, links: [{ placementKey: 'instagram-bio' }] },
    });
    expect(parsePayload('campaign.create', { fields: { ...fields, name: '' } }).ok).toBe(false);
  });

  it('needs something to change in an edit', () => {
    expect(parsePayload('campaign.edit', { campaignId: 'c1', changes: {} }).ok).toBe(false);
    expect(
      parsePayload('campaign.edit', {
        campaignId: 'c1',
        baseUpdatedAt: 1700,
        changes: { endsAt: '2026-12-31', status: 'archived' },
      })
    ).toMatchObject({ ok: true, value: { changes: { endsAt: '2026-12-31', status: 'archived' } } });
    expect(
      parsePayload('campaign.edit', { campaignId: 'c1', changes: { status: 'gone' } }).ok
    ).toBe(false);
  });
});

describe('describing an email suggestion', () => {
  it('names what it acts on', () => {
    expect(describeSuggestion('journey.edit', { previousName: 'Welcome', name: 'Welcome!' })).toBe(
      'Edit journey: Welcome'
    );
    expect(
      describeSuggestion('newsletter.create', { content: { subject: 'December at Pyre' } })
    ).toBe('New newsletter: December at Pyre');
    expect(describeSuggestion('campaign.create', { fields: { name: 'Holiday' } })).toBe(
      'New campaign: Holiday'
    );
  });
});

describe('who decides an email suggestion', () => {
  const journeysOnly = {
    isAdmin: false,
    pages: ['/admin/journeys', '/admin/ask'],
    source: 'db' as const,
  };
  it('is the deciders, and whoever holds the page it lands on', () => {
    expect(canDecideSuggestion(journeysOnly, 'journey.edit')).toBe(true);
    expect(canDecideSuggestion(journeysOnly, 'newsletter.edit')).toBe(false);
    expect(canDecideSuggestion(journeysOnly, 'sop.edit')).toBe(false);
    expect(decidableKinds(journeysOnly)).toEqual(['journey.create', 'journey.edit']);
    expect(canDecideSuggestion({ isAdmin: true, pages: [], source: 'db' }, 'campaign.create')).toBe(
      true
    );
  });
});

describe('what a journey edit changes', () => {
  it('reports added, archived and changed steps, and what changed on each', () => {
    const after = definition(
      [
        step('hello', 'Welcome to Pyre'),
        step('nudge', 'Still thinking?', { archived: true }),
        step('offer', 'A first-visit offer'),
      ],
      { exitIf: [{ type: 'has-tag', tag: 'member' }] }
    );
    const changes = journeyStepChanges(DEF, after);
    expect(changes.map((c) => [c.key, c.change])).toEqual([
      ['hello', 'changed'],
      ['nudge', 'archived'],
      ['offer', 'added'],
    ]);
    expect(changes[0].details).toContain('subject: "Welcome" -> "Welcome to Pyre"');
    expect(journeyLevelChanges(DEF, after)).toEqual(['exit rules changed']);
  });

  it('counts changed blocks in newsletter content', () => {
    expect(contentChanges(content('A', 'one'), content('A', 'two'))).toEqual([
      '1 block changed (1 -> 1 blocks)',
    ]);
    expect(contentChanges(null, content('A'))).toEqual(['new content']);
  });
});
