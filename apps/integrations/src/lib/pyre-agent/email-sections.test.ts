import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type EmailSection, JOURNEY_SHELF, NEWSLETTER_SHELF } from '@/lib/email/sections';
import type { ApplyStep } from './types';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

const { checkEmailSectionChange, orderBody, replayEmailSectionChange } = await import(
  './email-sections'
);
type ArrangedPage = import('./email-sections').ArrangedPage;
const { readRequest } = await import('./actions');

let sections: EmailSection[] = [];
let items: { id: string; name: string; sectionId: string | null }[] = [];
const load = async () => ({ sections, items });
const PAGE: ArrangedPage = { shelf: NEWSLETTER_SHELF, readTool: 'get_newsletters', load };
const JOURNEYS: ArrangedPage = { shelf: JOURNEY_SHELF, readTool: 'get_journeys', load };

const HOLDER = { isAdmin: false, pages: ['/admin/newsletters'] };
const db = {} as never;

const item = (id: string, sectionId: string | null) => ({ id, name: id.toUpperCase(), sectionId });

beforeEach(() => {
  sections = [
    { id: 's-monthly', name: 'Monthly', sort_order: 0 },
    { id: 's-events', name: 'Events', sort_order: 1 },
  ];
  items = [
    item('new', null),
    item('old', null),
    item('nov', 's-monthly'),
    item('dec', 's-monthly'),
  ];
});

async function check(input: Record<string, unknown>) {
  return checkEmailSectionChange(db, PAGE, HOLDER, input);
}

describe('checkEmailSectionChange', () => {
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
    expect(result.proposal.steps[1].resolveShelfOrder).toEqual({
      section: 'Every month',
      items: ['dec'],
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
    const without = await checkEmailSectionChange(
      db,
      PAGE,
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

describe('the journeys page', () => {
  it('is arranged the same way, by whoever holds it', async () => {
    const input = { place: [{ section: 'Events', journeys: ['nov'] }] };
    expect(await checkEmailSectionChange(db, JOURNEYS, HOLDER, input)).toMatchObject({ ok: false });
    const holder = { isAdmin: false, pages: ['/admin/journeys'] };
    const result = await checkEmailSectionChange(db, JOURNEYS, holder, input);
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.steps).toMatchObject([{ method: 'PUT', path: JOURNEY_SHELF.order }]);
    expect(readRequest({ request: { steps: result.proposal.steps } })).not.toBeNull();
    expect(await orderBody(db, JOURNEYS, { section: 'Events', items: ['nov'] })).toEqual({
      sectionId: 's-events',
      journeyIds: ['nov'],
    });
  });
});

describe('orderBody', () => {
  it('sends the whole list, what was placed first', async () => {
    expect(await orderBody(db, PAGE, { section: 'Monthly', items: ['old', 'dec'] })).toEqual({
      sectionId: 's-monthly',
      newsletterIds: ['old', 'dec', 'nov'],
    });
    expect(await orderBody(db, PAGE, { section: null, items: ['nov'] })).toEqual({
      sectionId: null,
      newsletterIds: ['nov', 'new', 'old'],
    });
    expect(await orderBody(db, PAGE, { sections: ['Events'] })).toEqual({
      sectionIds: ['s-events', 's-monthly'],
    });
    expect(await orderBody(db, PAGE, { section: 'Gone', items: ['nov'] })).toBeNull();
  });
});

describe('replayEmailSectionChange', () => {
  const place = (section: string): ApplyStep => ({
    method: 'PUT',
    path: '/api/admin/newsletter-order',
    body: {},
    resolveShelfOrder: { section, items: ['new'] },
  });

  it('runs what it can and says what did not go', async () => {
    const run = vi.fn(async () => ({ status: 200, body: {} }));
    expect(await replayEmailSectionChange(db, PAGE, [place('Events'), place('Gone')], run)).toEqual(
      {
        ok: true,
        failed: ['placing newsletters in Gone'],
      }
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(await replayEmailSectionChange(db, PAGE, [place('Gone')], run)).toMatchObject({
      ok: false,
    });
  });
});
