// What /admin/email-templates lists, and who may change each.

import { describe, expect, it } from 'vitest';
import { matchesFilter, matchesSearch } from '@/components/admin/email-templates/templatesUi';
import type { StarterDto } from './api-types';
import { BUILT_IN_KEYS, listTemplates, readDescription } from './list';

const starter: StarterDto = {
  id: '7b0c0a52-0000-4000-8000-000000000001',
  name: 'Event announcement',
  content: { type: 'blocks', subject: 'Join us', preview: '', background: 'clouds', blocks: [] },
  updatedBy: null,
  updatedAt: '2026-12-22T00:00:00Z',
};
const gate = { isLive: (key: string) => key === 'confirmation', overrides: { confirmation: true } };
const list = (isAdmin = false, places: Parameters<typeof listTemplates>[3] = []) =>
  listTemplates({ isAdmin, pages: ['/admin/email-templates'] }, gate, [starter], places);
const find = (id: string, isAdmin = false) => {
  const template = list(isAdmin).find((entry) => entry.id === id);
  if (!template) throw new Error(`${id} is not listed`);
  return template;
};

describe('listTemplates', () => {
  it('lists every email the app sends, and the ones people made', () => {
    expect(list().map((template) => template.id)).toEqual([starter.id, ...BUILT_IN_KEYS]);
  });

  it('says which are live, and whether that was set here', () => {
    expect(find('confirmation')).toMatchObject({ live: true, liveSource: 'db' });
    expect(find('partner-verified')).toMatchObject({ live: false, liveSource: 'env' });
  });

  it('lets only admins change a staff email, and nobody one written for each send', () => {
    expect(find('confirmation').canEdit).toBe(true);
    expect(find('weekly-shifts').canEdit).toBe(false);
    expect(find('weekly-shifts', true).canEdit).toBe(true);
    expect(find('newsletter', true).canEdit).toBe(false);
  });

  it('puts one where it was placed, and the rest in no section', () => {
    const placed = list(false, [
      { id: 'confirmation', section_id: 's1', sort_order: 20, description: null },
    ]);
    expect(placed.find((t) => t.id === 'confirmation')).toMatchObject({
      sectionId: 's1',
      sortOrder: 20,
    });
    expect(placed.filter((t) => t.sectionId === null)).toHaveLength(BUILT_IN_KEYS.length);
  });
});

describe('what each is for', () => {
  it('is what staff wrote, else what it ships with, else nothing', () => {
    const placed = list(false, [
      { id: 'confirmation', section_id: null, sort_order: 20, description: 'Sent on booking' },
    ]);
    expect(placed.find((t) => t.id === 'confirmation')?.description).toBe('Sent on booking');
    expect(find('partner-verified').description).toMatch(/discount is on their account/);
    expect(find('newsletter').description).toMatch(/newsletter/i);
    expect(find(starter.id).description).toBe('');
  });

  it('is one line, and short enough for a card', () => {
    expect(readDescription('  For\n events ')).toEqual({ ok: true, description: 'For events' });
    expect(readDescription('x'.repeat(301)).ok).toBe(false);
    expect(readDescription(undefined).ok).toBe(false);
  });
});

describe('the filter and the search', () => {
  it('narrows to live, gated or starters', () => {
    const ids = (filter: Parameters<typeof matchesFilter>[1]) =>
      list()
        .filter((template) => matchesFilter(template, filter))
        .map((template) => template.id);
    expect(ids('Live')).toEqual(['confirmation']);
    expect(ids('Starters')).toEqual([starter.id]);
    expect(ids('Gated')).toHaveLength(BUILT_IN_KEYS.length - 1);
  });

  it('finds one by its name, its key or who gets it', () => {
    expect(matchesSearch(find('confirmation'), 'booking')).toBe(true);
    expect(matchesSearch(find('partner-verified'), 'partner-verified')).toBe(true);
    expect(matchesSearch(find('weekly-shifts'), 'staff week')).toBe(true);
    expect(matchesSearch(find('confirmation'), 'swap')).toBe(false);
  });
});
