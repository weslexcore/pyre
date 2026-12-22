// Pyre Agent's proposals for the mailing list and its segments: who each is
// refused for, and the calls it stores for the Subscribers page's own routes.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ getDb: () => null }));
vi.mock('@/lib/email/newsletter/segments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/newsletter/segments')>()),
  loadSegments: vi.fn(),
  findPerson: vi.fn(),
  matchingIds: vi.fn(),
  audienceSize: vi.fn(),
  segmentInUse: vi.fn(),
}));

const lib = await import('@/lib/email/newsletter/segments');
const { checkSubscriberAction } = await import('./subscribers');
const { readRequest } = await import('./actions');

const HOLDER = { isAdmin: false, pages: ['/admin/subscribers'] };
const ADMIN = { isAdmin: true, pages: ['/admin/subscribers'] };
const SEGMENT = {
  id: '7b0c0a52-0000-4000-8000-000000000001',
  name: 'Regulars',
  rules: { clickedWithinDays: 30 },
  addedByHand: 0,
  subscribers: 12,
  reachable: 11,
};
/** The subscribers table: everyone but nobody@. */
const db = {
  from: () => ({
    select: () => ({
      in: async (_: string, emails: string[]) => ({
        data: emails
          .filter((email) => !email.startsWith('nobody'))
          .map((email) => ({ id: `id-${email}`, email })),
        error: null,
      }),
    }),
  }),
} as never;

type Kind = Parameters<typeof checkSubscriberAction>[2];
const check = (kind: Kind, input: Record<string, unknown>, access = HOLDER) =>
  checkSubscriberAction(db, access as never, kind, input);
async function stored(kind: Kind, input: Record<string, unknown>, access = HOLDER) {
  const result = await check(kind, input, access);
  if (!result.ok) throw new Error(result.error);
  // What is stored has to survive being read back to apply.
  const request = readRequest({ request: { steps: result.proposal.steps } });
  expect(request?.steps).toHaveLength(result.proposal.steps.length);
  return result.proposal;
}

beforeEach(() => {
  vi.mocked(lib.loadSegments).mockResolvedValue([SEGMENT] as never);
  vi.mocked(lib.findPerson).mockResolvedValue(null);
  vi.mocked(lib.matchingIds).mockResolvedValue([]);
  vi.mocked(lib.audienceSize).mockResolvedValue({ subscribers: 3, reachable: 2 } as never);
  vi.mocked(lib.segmentInUse).mockResolvedValue(null);
});

it('is refused without the Subscribers page', async () => {
  const other = { isAdmin: false, pages: ['/admin/newsletters'] };
  expect(await check('segment.remove', { segment: 'Regulars' }, other)).toMatchObject({
    ok: false,
  });
});

describe('people', () => {
  it('are added one call each, and the welcome email is said', async () => {
    const proposal = await stored('subscriber.add', {
      people: [{ email: 'Mia@Example.com', firstName: 'Mia' }, { email: 'sam@example.com' }],
    });
    expect(proposal.steps.map((step) => step.body.email)).toEqual([
      'mia@example.com',
      'sam@example.com',
    ]);
    expect(proposal.details.join(' ')).toContain('welcome email');
  });

  it('are not added again, or back after opting out', async () => {
    for (const status of ['subscribed', 'unsubscribed', 'bounced']) {
      vi.mocked(lib.findPerson).mockResolvedValue({ status } as never);
      expect(await check('subscriber.add', { people: [{ email: 'a@example.com' }] })).toMatchObject(
        { ok: false }
      );
    }
  });

  it('are tagged by segment, in calls the route takes', async () => {
    vi.mocked(lib.matchingIds).mockResolvedValue(Array.from({ length: 501 }, (_, i) => `${i}`));
    const { steps, summary } = await stored('subscriber.change', {
      segment: 'regulars',
      addTags: ['Warm', 'warm '],
    });
    expect(steps.map((step) => (step.body.ids as string[]).length)).toEqual([500, 1]);
    expect(steps[0].body.add).toEqual(['warm']);
    expect(summary).toContain('501 people');
  });

  it('need one way of saying who, all of them on the list', async () => {
    for (const input of [
      { addTags: ['warm'] },
      { people: ['a@example.com'], segment: 'Regulars', addTags: ['warm'] },
      { people: ['nobody@example.com'], addTags: ['warm'] },
      { people: ['a@example.com'] },
      { rules: { nonsense: 1 }, addTags: ['warm'] },
    ]) {
      expect(await check('subscriber.change', input), JSON.stringify(input)).toMatchObject({
        ok: false,
      });
    }
  });

  it('have their details edited by an admin, one at a time', async () => {
    const input = { people: ['a@example.com'], firstName: 'Ana', phone: '' };
    expect(await check('subscriber.change', input)).toMatchObject({ ok: false });
    expect((await stored('subscriber.change', input, ADMIN)).steps[0].body).toEqual({
      email: 'a@example.com',
      firstName: 'Ana',
      phone: '',
    });
    const two = { ...input, people: ['a@example.com', 'b@example.com'] };
    expect(await check('subscriber.change', two, ADMIN)).toMatchObject({ ok: false });
  });

  it('are unsubscribed only while subscribed', async () => {
    const input = { people: ['a@example.com'] };
    expect(await check('subscriber.unsubscribe', input)).toMatchObject({ ok: false });
    vi.mocked(lib.findPerson).mockResolvedValue({ status: 'subscribed' } as never);
    expect((await stored('subscriber.unsubscribe', input)).details.join(' ')).toContain(
      "can't be undone"
    );
  });
});

describe('segments', () => {
  it('are made of rules, people, or both, under a name of their own', async () => {
    const made = await stored('segment.create', {
      name: 'New faces',
      rules: { joinedWithinDays: 30 },
      people: ['a@example.com'],
    });
    expect(made.steps[0].body).toEqual({
      name: 'New faces',
      rules: { joinedWithinDays: 30 },
      subscriberIds: ['id-a@example.com'],
    });
    expect(made.details.join(' ')).toContain('3 people now');
    expect(await check('segment.create', { name: 'Empty' })).toMatchObject({ ok: false });
    expect(
      await check('segment.create', { name: 'REGULARS', rules: { joinedWithinDays: 3 } })
    ).toMatchObject({ ok: false });
  });

  it('change in one proposal, and not when nothing would', async () => {
    const { steps } = await stored('segment.change', {
      segment: 'Regulars',
      name: 'Clickers',
      addPeople: ['a@example.com'],
    });
    expect(steps.map((step) => step.body)).toEqual([
      { id: SEGMENT.id, name: 'Clickers' },
      { segmentId: SEGMENT.id, add: ['id-a@example.com'], remove: [] },
    ]);
    expect(
      await check('segment.change', { segment: 'Regulars', rules: SEGMENT.rules })
    ).toMatchObject({ ok: false });
  });

  it('are held while a newsletter needs them, except the name', async () => {
    vi.mocked(lib.segmentInUse).mockResolvedValue('A newsletter is scheduled to it');
    expect(await check('segment.remove', { segment: 'Regulars' })).toMatchObject({ ok: false });
    expect(
      await check('segment.change', { segment: 'Regulars', rules: { joinedWithinDays: 3 } })
    ).toMatchObject({ ok: false });
    await stored('segment.change', { segment: 'Regulars', name: 'Clickers' });
  });
});
