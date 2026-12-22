import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewsletterDto, NewsletterSectionDto } from '@/lib/email/newsletter/api-types';
import type { ApplyStep } from './types';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

let sections: NewsletterSectionDto[] = [];
let issues: NewsletterDto[] = [];

vi.mock('@/lib/email/newsletter/admin', () => ({ listIssues: async () => issues }));
vi.mock('@/lib/email/newsletter/sections', async (original) => ({
  ...(await original<typeof import('@/lib/email/newsletter/sections')>()),
  loadNewsletterSections: async () => sections,
}));

const { checkNewsletterSectionChange, orderBody, replayNewsletterSectionChange } = await import(
  './newsletter-sections'
);
const { readRequest } = await import('./actions');

const HOLDER = { isAdmin: false, pages: ['/admin/newsletters'] };
const db = {} as never;

const issue = (id: string, sectionId: string | null, sortOrder: number, day: number) =>
  ({
    id,
    sectionId,
    sortOrder,
    createdAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`,
    content: { subject: id.toUpperCase() },
  }) as NewsletterDto;

beforeEach(() => {
  sections = [
    { id: 's-monthly', name: 'Monthly', sort_order: 0 },
    { id: 's-events', name: 'Events', sort_order: 1 },
  ];
  issues = [
    issue('new', null, 0, 9),
    issue('old', null, 0, 1),
    issue('nov', 's-monthly', 10, 3),
    issue('dec', 's-monthly', 20, 4),
  ];
});

async function check(input: Record<string, unknown>) {
  return checkNewsletterSectionChange(db, HOLDER, input);
}

describe('checkNewsletterSectionChange', () => {
  it('makes a section, files issues in it, and puts it first', async () => {
    const result = await check({
      createSections: ['Archive'],
      place: [{ section: 'archive', newsletters: ['old', 'nov'] }],
      sectionOrder: ['Archive'],
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.details).toEqual([
      'New section: Archive',
      'Put in Archive: OLD, NOV',
      'Sections in this order: Archive, Monthly, Events',
    ]);
    // What actions.ts stores reads back as the same steps.
    expect(readRequest({ request: { steps: result.proposal.steps } })?.steps).toEqual(
      result.proposal.steps
    );
  });

  it('reorders within a section, under its old or its new name', async () => {
    const result = await check({
      renameSections: [{ section: 'Monthly', name: 'Every month' }],
      place: [{ section: 'Monthly', newsletters: ['dec'] }],
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.details[1]).toBe('First in Every month: DEC');
    expect(result.proposal.steps[1].resolveNewsletterOrder).toEqual({
      section: 'Every month',
      newsletters: ['dec'],
    });
  });

  it('removes a section only once nothing is left in it', async () => {
    expect(await check({ removeSections: ['Monthly'] })).toMatchObject({ ok: false });
    const emptied = await check({
      place: [{ section: null, newsletters: ['nov', 'dec'] }],
      removeSections: ['Monthly'],
    });
    if (!emptied.ok) throw new Error(emptied.error);
    expect(emptied.proposal.steps.at(-1)).toMatchObject({
      method: 'DELETE',
      query: { id: 's-monthly' },
    });
  });

  it('refuses what cannot be done, and what changes nothing', async () => {
    const without = await checkNewsletterSectionChange(
      db,
      { isAdmin: false, pages: ['/admin/boards'] },
      { createSections: ['X'] }
    );
    expect(without.ok).toBe(false);
    for (const input of [
      {},
      { createSections: ['events'] },
      { place: [{ section: 'Nowhere', newsletters: ['nov'] }] },
      { place: [{ section: 'Events', newsletters: ['missing'] }] },
      { place: [{ section: 'Events', newsletters: ['nov', 'nov'] }] },
      { place: [{ newsletters: ['nov'] }] },
      { place: [{ section: 'Monthly', newsletters: ['nov', 'dec'] }] },
      { sectionOrder: ['Monthly', 'Events'] },
    ]) {
      expect(await check(input), JSON.stringify(input)).toMatchObject({ ok: false });
    }
  });
});

describe('orderBody', () => {
  it('sends the whole list, what was placed first', async () => {
    expect(await orderBody(db, { section: 'Monthly', newsletters: ['old', 'dec'] })).toEqual({
      sectionId: 's-monthly',
      newsletterIds: ['old', 'dec', 'nov'],
    });
    expect(await orderBody(db, { section: null, newsletters: ['nov'] })).toEqual({
      sectionId: null,
      newsletterIds: ['nov', 'new', 'old'],
    });
    expect(await orderBody(db, { sections: ['Events'] })).toEqual({
      sectionIds: ['s-events', 's-monthly'],
    });
    expect(await orderBody(db, { section: 'Gone', newsletters: ['nov'] })).toBeNull();
  });
});

describe('replayNewsletterSectionChange', () => {
  const place = (section: string): ApplyStep => ({
    method: 'PUT',
    path: '/api/admin/newsletter-order',
    body: {},
    resolveNewsletterOrder: { section, newsletters: ['new'] },
  });

  it('runs what it can and says what did not go', async () => {
    const run = vi.fn(async () => ({ status: 200, body: {} }));
    expect(await replayNewsletterSectionChange(db, [place('Events'), place('Gone')], run)).toEqual({
      ok: true,
      failed: ['placing issues in Gone'],
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await replayNewsletterSectionChange(db, [place('Gone')], run)).toMatchObject({
      ok: false,
    });
  });
});
