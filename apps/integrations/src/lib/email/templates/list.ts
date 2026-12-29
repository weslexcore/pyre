// Everything on /admin/email-templates: the emails the app sends (the
// registry), the templates people made (./starters), and where each sits.
// Server-only.

import type { PageAccess } from '@/components/admin/adminTools';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import type { EmailTemplateKey } from '@/emails/types';
import type { EmailGate } from '@/lib/email/dev-mode';
import {
  type EmailSection,
  inSectionOrder,
  loadSections,
  TEMPLATE_SHELF,
} from '@/lib/email/sections';
import type { Db } from '@/lib/http/route';
import {
  type BuiltInTemplate,
  type StarterDto,
  TEMPLATE_DESCRIPTION_MAX,
  type TemplateListItem,
} from './api-types';
import {
  canEditTemplate,
  type EditableTemplateKey,
  isEditableTemplateKey,
  TEMPLATE_CATALOG,
  TEMPLATE_GROUP_LABELS,
} from './catalog';
import { listStarters } from './starters';

/** The ones the catalog leaves out: their words are written for each send. */
const WRITTEN_PER_SEND: Record<
  Exclude<EmailTemplateKey, EditableTemplateKey>,
  Pick<BuiltInTemplate, 'name' | 'group' | 'description' | 'writtenOn'>
> = {
  journey: {
    name: 'Journey emails',
    group: TEMPLATE_GROUP_LABELS.customers,
    description:
      'Every email a journey sends. While this is not live, no journey reaches real recipients.',
    writtenOn: { href: '/admin/journeys', label: 'Journeys' },
  },
  newsletter: {
    name: 'Newsletter',
    group: TEMPLATE_GROUP_LABELS.customers,
    description: 'Every newsletter. While this is not live, no newsletter can be sent.',
    writtenOn: { href: '/admin/newsletters', label: 'Newsletters' },
  },
  'admin-message': {
    name: 'Team message',
    group: TEMPLATE_GROUP_LABELS.staff,
    description: 'A message sent to staff from Messages, as an email.',
    writtenOn: { href: '/admin/messages', label: 'Messages' },
  },
  'pyre-agent-email': {
    name: 'Pyre Agent email',
    group: TEMPLATE_GROUP_LABELS.staff,
    description: 'An email Pyre Agent writes for someone on the team.',
    writtenOn: null,
  },
  'pyre-agent-reply': {
    name: 'Pyre Agent reply',
    group: TEMPLATE_GROUP_LABELS.staff,
    description:
      "Pyre Agent's answer to an email someone on the team sent to its address, to everyone on that email.",
    writtenOn: null,
  },
  'task-reminder': {
    name: 'Task reminder',
    group: TEMPLATE_GROUP_LABELS.staff,
    description: 'A reminder set on a task, to the people it is for, when it asks for an email.',
    writtenOn: { href: '/admin/boards', label: 'Boards' },
  },
};

export const BUILT_IN_KEYS = Object.keys(EMAIL_TEMPLATES) as EmailTemplateKey[];

export const isBuiltInKey = (id: unknown): id is EmailTemplateKey =>
  (BUILT_IN_KEYS as unknown[]).includes(id);

/** What an email the app sends is called, who gets it, and what it ships saying it is for. */
function shippedWith(key: EmailTemplateKey) {
  if (!isEditableTemplateKey(key)) return WRITTEN_PER_SEND[key];
  const { label, group, description } = TEMPLATE_CATALOG[key];
  return { name: label, group: TEMPLATE_GROUP_LABELS[group], description, writtenOn: null };
}

/** A template's description until someone writes one. */
const usualDescription = (id: string) => (isBuiltInKey(id) ? shippedWith(id).description : '');

export interface TemplatePlace {
  id: string;
  section_id: string | null;
  sort_order: number;
  /** What staff wrote it is for; null for the one it ships with. */
  description: string | null;
}

/** Where a coded template sits until someone arranges it: registry order. */
const usualOrder = (index: number) => (index + 1) * 10;

/** The page's templates; one with no place yet is in no section, where a new one starts. */
export function listTemplates(
  access: PageAccess,
  gate: Pick<EmailGate, 'isLive' | 'overrides'>,
  starters: StarterDto[],
  places: TemplatePlace[]
): TemplateListItem[] {
  const placed = new Map(places.map((place) => [place.id, place]));
  const placeOf = (id: string, sortOrder: number) => {
    const place = placed.get(id);
    return {
      sectionId: place?.section_id ?? null,
      sortOrder: place?.sort_order ?? sortOrder,
      description: place?.description ?? usualDescription(id),
    };
  };
  return [
    ...starters.map((starter) => ({
      kind: 'starter' as const,
      id: starter.id,
      name: starter.name,
      canEdit: true,
      content: starter.content,
      ...placeOf(starter.id, 0),
    })),
    ...BUILT_IN_KEYS.map((key, index) => {
      return {
        kind: 'builtin' as const,
        id: key,
        ...shippedWith(key),
        canEdit: isEditableTemplateKey(key) && canEditTemplate(access, key),
        live: gate.isLive(key),
        liveSource: key in gate.overrides ? ('db' as const) : ('env' as const),
        props: EMAIL_PREVIEW_PROPS[key] as unknown as Record<string, unknown>,
        ...placeOf(key, usualOrder(index)),
      };
    }),
  ];
}

export async function loadPlaces(db: Db): Promise<TemplatePlace[]> {
  const { data, error } = await db
    .from('email_template_places')
    .select('id, section_id, sort_order, description');
  if (error) throw new Error(`Could not read where the templates sit: ${error.message}`);
  return (data ?? []) as TemplatePlace[];
}

/** Gives every template a place, where the page already shows it, so an order can be written. */
export async function ensurePlaces(db: Db): Promise<void> {
  const starters = await listStarters(db);
  const { error } = await db.from('email_template_places').upsert(
    [
      ...BUILT_IN_KEYS.map((key, index) => ({
        id: key as string,
        starter_id: null as string | null,
        sort_order: usualOrder(index),
      })),
      ...starters.map(({ id }) => ({ id, starter_id: id, sort_order: 0 })),
    ],
    { onConflict: 'id', ignoreDuplicates: true }
  );
  if (error) throw new Error(`Could not place the templates: ${error.message}`);
}

/** The page as it is arranged, for Pyre Agent: its sections, and its templates top to bottom. */
export async function loadArrangement(db: Db): Promise<{
  sections: EmailSection[];
  starters: StarterDto[];
  templates: TemplateListItem[];
}> {
  const [sections, starters, places] = await Promise.all([
    loadSections(db, TEMPLATE_SHELF),
    listStarters(db),
    loadPlaces(db),
  ]);
  const templates = listTemplates(
    { isAdmin: false, pages: [] },
    { isLive: () => false, overrides: {} },
    starters,
    places
  );
  return { sections, starters, templates: inSectionOrder(templates, sections, byId) };
}

/** What orders templates at the same position. */
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

/** What one template is for, as its card says it. */
export async function loadDescription(db: Db, id: string): Promise<string> {
  const { data, error } = await db
    .from('email_template_places')
    .select('description')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`Could not read the description: ${error.message}`);
  return (data as { description: string | null } | null)?.description ?? usualDescription(id);
}

export type DescribeResult =
  | { ok: true; description: string }
  | { ok: false; status: number; error: string };

/** A description on one line, or why it can't be one. */
export function readDescription(
  value: unknown
): { ok: true; description: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: 'description is required' };
  const description = value.replace(/\s+/g, ' ').trim();
  return description.length <= TEMPLATE_DESCRIPTION_MAX
    ? { ok: true, description }
    : {
        ok: false,
        error: `The description must be ${TEMPLATE_DESCRIPTION_MAX} characters or fewer`,
      };
}

/** Says what a template is for. Blank, or what it ships with, goes back to that. */
export async function describeTemplate(
  db: Db,
  id: string,
  value: unknown
): Promise<DescribeResult> {
  const read = readDescription(value);
  if (!read.ok) return { ...read, status: 400 };
  const usual = usualDescription(id);
  const description = read.description === usual ? null : read.description || null;
  await ensurePlaces(db);
  const { data, error } = await db
    .from('email_template_places')
    .update({ description })
    .eq('id', id)
    .select('id')
    .maybeSingle();
  if (error) return { ok: false, status: 500, error: error.message };
  if (!data) return { ok: false, status: 404, error: 'This template no longer exists.' };
  return { ok: true, description: description ?? usual };
}
