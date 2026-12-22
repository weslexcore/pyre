// The sections on /admin/newsletters, /admin/journeys and /admin/email-templates, as Pyre Agent
// proposes changes to them: new sections, renamed ones, removed (empty) ones,
// the order they come in, and what sits in each and in what order. Checked
// against the live page and the asker's access (whoever holds the page
// arranges it), and stored as the calls the page's own routes take.
//
// Sections are named, so things can go into a section the same proposal makes.
// The two order calls are worked out again at apply time from the page as it
// is then (orderBody): what the proposal placed comes first, in its order,
// then whatever else is there. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { journeysInOrder, loadJourneySections } from '@/lib/email/journeys/sections';
import { listJourneyRows } from '@/lib/email/journeys/store';
import { listIssues } from '@/lib/email/newsletter/admin';
import { issuesInOrder, loadNewsletterSections } from '@/lib/email/newsletter/sections';
import {
  type EmailSection,
  type EmailShelf,
  JOURNEY_SHELF,
  SECTION_LIMITS as LIMITS,
  NEWSLETTER_SHELF,
  TEMPLATE_SHELF,
} from '@/lib/email/sections';
import { loadArrangement } from '@/lib/email/templates/list';
import type { ActionKind, ApplyStep } from './types';

export interface ArrangedPage {
  shelf: EmailShelf;
  /** The agent's tool that gives the ids. */
  readTool: string;
  /** The page as it is: its sections, and its things top to bottom. */
  load: (db: SupabaseClient) => Promise<{
    sections: EmailSection[];
    items: { id: string; name: string; sectionId: string | null }[];
  }>;
}

export const NEWSLETTERS: ArrangedPage = {
  shelf: NEWSLETTER_SHELF,
  readTool: 'get_newsletters',
  async load(db) {
    const [sections, issues] = await Promise.all([loadNewsletterSections(db), listIssues(db)]);
    const items = issuesInOrder(issues, sections).map((issue) => ({
      id: issue.id,
      name: issue.content.subject,
      sectionId: issue.sectionId,
    }));
    return { sections, items };
  },
};

export const JOURNEYS: ArrangedPage = {
  shelf: JOURNEY_SHELF,
  readTool: 'get_journeys',
  async load(db) {
    const [sections, rows] = await Promise.all([loadJourneySections(db), listJourneyRows()]);
    const items = rows.map(({ row }) => ({
      id: row.id,
      name: row.name,
      sectionId: row.section_id,
      sortOrder: row.sort_order,
    }));
    return { sections, items: journeysInOrder(items, sections) };
  },
};

export const TEMPLATES: ArrangedPage = {
  shelf: TEMPLATE_SHELF,
  readTool: 'get_email_templates',
  async load(db) {
    const { sections, templates } = await loadArrangement(db);
    return { sections, items: templates };
  },
};

/** The page each kind of proposal arranges. */
export const ARRANGED_PAGES: Partial<Record<ActionKind, ArrangedPage>> = {
  'newsletter_section.change': NEWSLETTERS,
  'journey_section.change': JOURNEYS,
  'email_template_section.change': TEMPLATES,
};

export const sectionSteps = ({ sections, order }: EmailShelf): string[] => [
  `POST ${sections}`,
  `PATCH ${sections}`,
  `DELETE ${sections}`,
  `PUT ${order}`,
];

const MAX_CHANGES = 40;

type Checked =
  | { ok: true; proposal: { summary: string; details: string[]; steps: ApplyStep[] } }
  | { ok: false; error: string };

type ShelfOrder = NonNullable<ApplyStep['resolveShelfOrder']>;

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function record(value: unknown): Record<string, unknown> {
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** `first`, then the rest of `all` in the order it was in. */
function leading(first: string[], all: string[]): string[] {
  return [...first, ...all.filter((id) => !first.includes(id))];
}

/**
 * { createSections?: string[], renameSections?: [{ section, name }],
 *   sectionOrder?: string[], place?: [{ section: name | null, <plural>: id[] }],
 *   removeSections?: string[] }
 */
export async function checkEmailSectionChange(
  db: SupabaseClient,
  { shelf, load, readTool }: ArrangedPage,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canViewPage(access, shelf.page)) {
    return fail(`This person does not hold the ${shelf.title} page, so they cannot arrange it`);
  }
  const creates = list(input.createSections).map(text);
  const renames = list(input.renameSections).map(record);
  const order = list(input.sectionOrder).map(text);
  const places = list(input.place).map(record);
  const removes = list(input.removeSections).map(text);
  const total = creates.length + renames.length + places.length + removes.length;
  if (total + order.length === 0) {
    return fail(
      'Nothing to change: give createSections, renameSections, sectionOrder, place, or removeSections'
    );
  }
  if (total > MAX_CHANGES) return fail(`At most ${MAX_CHANGES} changes in one proposal`);

  const { sections: current, items } = await load(db);
  // The page as it will be, changed along with each step. `was` is the name
  // a section has now, which later parts of the same proposal may still use.
  const sections = current.map((s) => ({ id: s.id, name: s.name, was: s.name }));
  const find = (name: string) =>
    sections.find((s) => s.id === name || same(s.name, name)) ??
    sections.find((s) => same(s.was, name));
  const groups = new Map<string | null, string[]>([[null, []]]);
  for (const s of sections) groups.set(s.id, []);
  for (const item of items) {
    (groups.get(item.sectionId) ?? groups.get(null))?.push(item.id);
  }
  const noSection = (name: string) =>
    fail(
      `No section "${name}"; the sections are ${sections.map((s) => s.name).join(', ') || 'none yet (make one with createSections)'}`
    );
  const badName = (name: string, exceptId?: string) => {
    if (!name || name.length > LIMITS.name) {
      return `A section name must be 1–${LIMITS.name} characters`;
    }
    return sections.some((s) => s.id !== exceptId && same(s.name, name))
      ? `There is already a section called "${name}"`
      : null;
  };

  const steps: ApplyStep[] = [];
  const details: string[] = [];

  for (const raw of renames) {
    const section = find(text(raw.section));
    if (!section) return noSection(text(raw.section));
    const name = text(raw.name);
    const bad = badName(name, section.id);
    if (bad) return fail(bad);
    if (name === section.name) continue;
    details.push(`Rename "${section.name}" to "${name}"`);
    section.name = name;
    steps.push({
      method: 'PATCH',
      path: shelf.sections,
      body: { id: section.id, name },
    });
  }
  for (const name of creates) {
    const bad = badName(name);
    if (bad) return fail(bad);
    // No id until it is made; its name stands in for one here.
    sections.push({ id: `new:${name}`, name, was: name });
    groups.set(`new:${name}`, []);
    steps.push({ method: 'POST', path: shelf.sections, body: { name } });
    details.push(`New section: ${name}`);
  }
  if (sections.length > LIMITS.sections) return fail('That would be more sections than fit');

  const placed = new Set<string>();
  for (const raw of places) {
    const wanted = raw.section === null ? '' : text(raw.section);
    if (raw.section !== null && !wanted) {
      return fail('Each place needs a section name, or null for no section');
    }
    const section = wanted ? find(wanted) : null;
    if (section === undefined) return noSection(wanted);
    const ids = list(raw[shelf.plural]).map(text);
    if (ids.length === 0) return fail(`Each place needs the ${shelf.plural} to put there`);
    const moved: string[] = [];
    for (const id of ids) {
      const item = items.find((i) => i.id === id);
      if (!item) return fail(`No ${shelf.noun} "${id}"; use an id from ${readTool}`);
      if (placed.has(id)) return fail(`"${item.name}" is placed twice`);
      placed.add(id);
      moved.push(item.name);
    }
    const key = section?.id ?? null;
    const before = groups.get(key) ?? [];
    const after = leading(ids, before);
    if (after.join() === before.join()) continue;
    for (const [group, members] of groups) {
      groups.set(
        group,
        members.filter((id) => !ids.includes(id))
      );
    }
    groups.set(key, after);
    steps.push({
      method: 'PUT',
      path: shelf.order,
      body: {},
      resolveShelfOrder: { section: section?.name ?? null, items: ids },
    });
    const names = moved.join(', ');
    const arriving = ids.some((id) => !before.includes(id));
    details.push(
      arriving
        ? section
          ? `Put in ${section.name}: ${names}`
          : `Take out of their section: ${names}`
        : `First in ${section?.name ?? 'the group with no section'}: ${names}`
    );
  }

  for (const name of removes) {
    const section = find(name);
    if (!section || section.id.startsWith('new:')) return noSection(name);
    const left = groups.get(section.id)?.length ?? 0;
    if (left > 0) {
      return fail(
        `"${section.name}" still has ${left} ${left === 1 ? shelf.noun : shelf.plural} in it; place them elsewhere in the same proposal first`
      );
    }
    sections.splice(sections.indexOf(section), 1);
    steps.push({
      method: 'DELETE',
      path: shelf.sections,
      query: { id: section.id },
      body: {},
    });
    details.push(`Remove the empty section ${section.name}`);
  }

  if (order.length > 0) {
    const first: string[] = [];
    for (const name of order) {
      const section = find(name);
      if (!section) return noSection(name);
      if (first.includes(section.id)) return fail(`"${section.name}" is in sectionOrder twice`);
      first.push(section.id);
    }
    const before = sections.map((s) => s.id);
    const after = leading(first, before);
    if (after.join() !== before.join()) {
      const nameOf = (id: string) => sections.find((s) => s.id === id)?.name ?? '';
      steps.push({
        method: 'PUT',
        path: shelf.order,
        body: {},
        resolveShelfOrder: { sections: first.map(nameOf) },
      });
      details.push(`Sections in this order: ${after.map(nameOf).join(', ')}`);
    }
  }
  if (steps.length === 0) return fail('That would not change anything');

  const summary =
    details.length === 1 ? details[0] : `Arrange the ${shelf.plural}: ${details.length} changes`;
  return { ok: true, proposal: { summary: summary.slice(0, 300), details, steps } };
}

/** An order call's body, against the page as it is now. Null when what it names is gone. */
export async function orderBody(
  db: SupabaseClient,
  { shelf, load }: ArrangedPage,
  order: ShelfOrder
): Promise<Record<string, unknown> | null> {
  const { sections, items } = await load(db);
  const find = (name: string): EmailSection | undefined => sections.find((s) => same(s.name, name));
  if ('sections' in order) {
    const first = order.sections.flatMap((name) => find(name)?.id ?? []);
    if (first.length === 0) return null;
    return {
      sectionIds: leading(
        first,
        sections.map((s) => s.id)
      ),
    };
  }
  const section = order.section === null ? null : find(order.section);
  if (section === undefined) return null;
  const sectionId = section?.id ?? null;
  const first = order.items.filter((id) => items.some((i) => i.id === id));
  if (first.length === 0) return null;
  return {
    sectionId,
    [shelf.itemIds]: leading(
      first,
      items.filter((i) => i.sectionId === sectionId).map((i) => i.id)
    ),
  };
}

function stepLabel(shelf: EmailShelf, step: ApplyStep): string {
  const order = step.resolveShelfOrder;
  if (order) {
    if ('sections' in order) return 'the order of the sections';
    return order.section
      ? `placing ${shelf.plural} in ${order.section}`
      : `taking ${shelf.plural} out of a section`;
  }
  if (step.method === 'DELETE') return 'removing a section';
  return `the section ${String(step.body.name)}`;
}

/** Run every call in order; a failed one is counted, not fatal. */
export async function replayEmailSectionChange(
  db: SupabaseClient,
  page: ArrangedPage,
  steps: ApplyStep[],
  run: (step: ApplyStep) => Promise<{ status: number; body: Record<string, unknown> }>
): Promise<{ ok: true; failed: string[] } | { ok: false; error: string }> {
  const failed: string[] = [];
  let firstError = '';
  for (const step of steps) {
    const body = step.resolveShelfOrder
      ? await orderBody(db, page, step.resolveShelfOrder)
      : step.body;
    if (!body) {
      failed.push(stepLabel(page.shelf, step));
      firstError ||= `The section or the ${page.shelf.plural} are gone`;
      continue;
    }
    const response = await run({ ...step, body });
    if (response.status >= 300) {
      failed.push(stepLabel(page.shelf, step));
      firstError ||=
        typeof response.body.error === 'string' ? response.body.error : `HTTP ${response.status}`;
    }
  }
  if (failed.length === steps.length) return fail(firstError || 'None of it could be applied');
  return { ok: true, failed };
}
