// Everything on /admin/email-templates: the emails the app sends (the
// registry), the templates people made (./starters), and where each sits.
// Server-only.

import type { PageAccess } from '@/components/admin/adminTools';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import type { EmailTemplateKey } from '@/emails/types';
import type { EmailGate } from '@/lib/email/dev-mode';
import type { Db } from '@/lib/http/route';
import type { BuiltInTemplate, StarterDto, TemplateListItem } from './api-types';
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
};

export const BUILT_IN_KEYS = Object.keys(EMAIL_TEMPLATES) as EmailTemplateKey[];

export interface TemplatePlace {
  id: string;
  section_id: string | null;
  sort_order: number;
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
    };
  };
  return [
    ...starters.map((starter) => ({
      kind: 'starter' as const,
      id: starter.id,
      name: starter.name,
      description: starter.content.subject,
      canEdit: true,
      content: starter.content,
      ...placeOf(starter.id, 0),
    })),
    ...BUILT_IN_KEYS.map((key, index) => {
      const words = isEditableTemplateKey(key)
        ? {
            name: TEMPLATE_CATALOG[key].label,
            group: TEMPLATE_GROUP_LABELS[TEMPLATE_CATALOG[key].group],
            description: TEMPLATE_CATALOG[key].description,
            writtenOn: null,
          }
        : WRITTEN_PER_SEND[key];
      return {
        kind: 'builtin' as const,
        id: key,
        ...words,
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
    .select('id, section_id, sort_order');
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
