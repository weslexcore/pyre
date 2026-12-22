// The sections on /admin/newsletters, as Pyre Agent proposes changes to them:
// new sections, renamed ones, removed (empty) ones, the order they come in,
// and which issues sit in each and in what order. Checked against the live
// page and the asker's access (whoever holds the page arranges it), and
// stored as the calls the page's own routes take.
//
// Sections are named, so issues can go into a section the same proposal makes.
// The two order calls take the whole list, so they are worked out again at
// apply time from the page as it is then (orderBody): what the proposal
// placed comes first, in its order, then whatever else is there. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { listIssues } from '@/lib/email/newsletter/admin';
import type { NewsletterDto, NewsletterSectionDto } from '@/lib/email/newsletter/api-types';
import {
  issuesInOrder,
  NEWSLETTER_SECTION_LIMITS as LIMITS,
  loadNewsletterSections,
  NEWSLETTER_ORDER_API,
  NEWSLETTER_SECTIONS_API,
} from '@/lib/email/newsletter/sections';
import type { ApplyStep } from './types';

export const NEWSLETTER_SECTION_STEPS: ReadonlySet<string> = new Set([
  `POST ${NEWSLETTER_SECTIONS_API}`,
  `PATCH ${NEWSLETTER_SECTIONS_API}`,
  `DELETE ${NEWSLETTER_SECTIONS_API}`,
  `PUT ${NEWSLETTER_ORDER_API}`,
]);

const MAX_CHANGES = 40;

type Checked =
  | { ok: true; proposal: { summary: string; details: string[]; steps: ApplyStep[] } }
  | { ok: false; error: string };

type NewsletterOrder = NonNullable<ApplyStep['resolveNewsletterOrder']>;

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
 *   sectionOrder?: string[], place?: [{ section: name | null, newsletters: id[] }],
 *   removeSections?: string[] }
 */
export async function checkNewsletterSectionChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canViewPage(access, '/admin/newsletters')) {
    return fail('This person does not hold the Newsletters page, so they cannot arrange it');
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

  const [current, issues] = await Promise.all([loadNewsletterSections(db), listIssues(db)]);
  // The page as it will be, changed along with each step. `was` is the name
  // a section has now, which later parts of the same proposal may still use.
  const sections = current.map((s) => ({ id: s.id, name: s.name, was: s.name }));
  const find = (name: string) =>
    sections.find((s) => s.id === name || same(s.name, name)) ??
    sections.find((s) => same(s.was, name));
  const groups = new Map<string | null, string[]>([[null, []]]);
  for (const s of sections) groups.set(s.id, []);
  for (const issue of issuesInOrder(issues, current)) {
    (groups.get(issue.sectionId) ?? groups.get(null))?.push(issue.id);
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
      path: NEWSLETTER_SECTIONS_API,
      body: { id: section.id, name },
    });
  }
  for (const name of creates) {
    const bad = badName(name);
    if (bad) return fail(bad);
    // No id until it is made; its name stands in for one here.
    sections.push({ id: `new:${name}`, name, was: name });
    groups.set(`new:${name}`, []);
    steps.push({ method: 'POST', path: NEWSLETTER_SECTIONS_API, body: { name } });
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
    const ids = list(raw.newsletters).map(text);
    if (ids.length === 0) return fail('Each place needs the newsletters to put there');
    const moved: NewsletterDto[] = [];
    for (const id of ids) {
      const issue = issues.find((i) => i.id === id);
      if (!issue) return fail(`No newsletter "${id}"; use an id from get_newsletters`);
      if (placed.has(id)) return fail(`"${issue.content.subject}" is placed twice`);
      placed.add(id);
      moved.push(issue);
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
      path: NEWSLETTER_ORDER_API,
      body: {},
      resolveNewsletterOrder: { section: section?.name ?? null, newsletters: ids },
    });
    const names = moved.map((issue) => issue.content.subject).join(', ');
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
        `"${section.name}" still has ${left} newsletter${left === 1 ? '' : 's'} in it; place them elsewhere in the same proposal first`
      );
    }
    sections.splice(sections.indexOf(section), 1);
    steps.push({
      method: 'DELETE',
      path: NEWSLETTER_SECTIONS_API,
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
        path: NEWSLETTER_ORDER_API,
        body: {},
        resolveNewsletterOrder: { sections: first.map(nameOf) },
      });
      details.push(`Sections in this order: ${after.map(nameOf).join(', ')}`);
    }
  }
  if (steps.length === 0) return fail('That would not change anything');

  const summary =
    details.length === 1 ? details[0] : `Arrange the newsletters: ${details.length} changes`;
  return { ok: true, proposal: { summary: summary.slice(0, 300), details, steps } };
}

/** An order call's body, against the page as it is now. Null when what it names is gone. */
export async function orderBody(
  db: SupabaseClient,
  order: NewsletterOrder
): Promise<Record<string, unknown> | null> {
  const sections = await loadNewsletterSections(db);
  const find = (name: string): NewsletterSectionDto | undefined =>
    sections.find((s) => same(s.name, name));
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
  const issues = issuesInOrder(await listIssues(db), sections);
  const first = order.newsletters.filter((id) => issues.some((i) => i.id === id));
  if (first.length === 0) return null;
  return {
    sectionId,
    newsletterIds: leading(
      first,
      issues.filter((i) => i.sectionId === sectionId).map((i) => i.id)
    ),
  };
}

function stepLabel(step: ApplyStep): string {
  const order = step.resolveNewsletterOrder;
  if (order) {
    if ('sections' in order) return 'the order of the sections';
    return order.section ? `placing issues in ${order.section}` : 'taking issues out of a section';
  }
  if (step.method === 'DELETE') return 'removing a section';
  return `the section ${String(step.body.name)}`;
}

/** Run every call in order; a failed one is counted, not fatal. */
export async function replayNewsletterSectionChange(
  db: SupabaseClient,
  steps: ApplyStep[],
  run: (step: ApplyStep) => Promise<{ status: number; body: Record<string, unknown> }>
): Promise<{ ok: true; failed: string[] } | { ok: false; error: string }> {
  const failed: string[] = [];
  let firstError = '';
  for (const step of steps) {
    const body = step.resolveNewsletterOrder
      ? await orderBody(db, step.resolveNewsletterOrder)
      : step.body;
    if (!body) {
      failed.push(stepLabel(step));
      firstError ||= 'The section or the newsletters are gone';
      continue;
    }
    const response = await run({ ...step, body });
    if (response.status >= 300) {
      failed.push(stepLabel(step));
      firstError ||=
        typeof response.body.error === 'string' ? response.body.error : `HTTP ${response.status}`;
    }
  }
  if (failed.length === steps.length) return fail(firstError || 'None of it could be applied');
  return { ok: true, failed };
}
