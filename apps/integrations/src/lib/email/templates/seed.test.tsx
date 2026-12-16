import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '@react-email/components';
import { type ComponentType, createElement, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import type { EmailPropsByTemplate } from '@/emails/types';
import { EDITABLE_TEMPLATE_KEYS, type EditableTemplateKey, TEMPLATE_CATALOG } from './catalog';
import { buildTemplateEmail } from './render';
import { parseTemplateDoc, type TemplateDoc } from './schema';

// The migration that moved the coded emails' words into email_templates
// seeds each row by hand from its .tsx. This renders every seeded row and the
// old component with the same props — each template's PreviewProps, then
// variants that take the other side of each condition — and checks that the
// subject and the plain text match, so the move changed no words.

const here = fileURLToPath(new URL('.', import.meta.url));
const migrations = join(here, '../../../../../supabase/migrations');
const file = readdirSync(migrations).find((name) => /_email_templates\.sql$/.test(name));
const sql = file ? readFileSync(join(migrations, file), 'utf8') : '';
const seedJson = sql.split('$seed$')[1] ?? '[]';
const seeded = new Map(
  (
    JSON.parse(seedJson) as { key: string; subject: string; preheader: string; content: unknown }[]
  ).map((row) => [row.key, row])
);

function seededDoc(key: EditableTemplateKey): TemplateDoc {
  const row = seeded.get(key);
  if (!row) throw new Error(`no seed row for ${key}`);
  const parsed = parseTemplateDoc(key, row);
  if (!parsed.ok) throw new Error(`${key}: ${parsed.issues.join('; ')}`);
  return parsed.doc;
}

const plain = async (element: ReactElement) =>
  (await render(element, { plainText: true })).replace(/\s+/g, ' ').trim();

/** Every link and image address in the HTML, in order. */
const addresses = async (element: ReactElement) =>
  [...(await render(element)).matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1]);

type Variant = {
  [K in EditableTemplateKey]: { key: K; props: EmailPropsByTemplate[K] };
}[EditableTemplateKey];

const sample = <K extends EditableTemplateKey>(key: K) => EMAIL_PREVIEW_PROPS[key];
const variant = <K extends EditableTemplateKey>(
  key: K,
  patch: Partial<EmailPropsByTemplate[K]>
): Variant => ({ key, props: { ...sample(key), ...patch } }) as unknown as Variant;

const VARIANTS: Variant[] = [
  ...EDITABLE_TEMPLATE_KEYS.map((key) => ({ key, props: sample(key) }) as Variant),
  variant('confirmation', { sessionType: 'social', timeLabel: '', arrivalLabel: undefined }),
  variant('confirmation', { sessionType: 'unknown-type', calendarLinks: undefined }),
  variant('partner-verification-request', {
    customerPhone: null,
    partnerMemberEmail: null,
    otherRecipientCount: 1,
  }),
  variant('partner-verification-request', { otherRecipientCount: undefined }),
  variant('partner-denied', { reason: 'expired' }),
  variant('partner-member-verified', {
    memberSince: null,
    validThrough: '2027-03-01T00:00:00.000Z',
  }),
  variant('partner-reconciliation', { members: [] }),
  variant('lost-found-found', {
    firstName: '',
    claimUrl: undefined,
    photoUrl: 'https://example.com/photo.jpg',
  }),
  variant('lost-found-claimed', { sessionLabel: '' }),
  variant('sub-request-notice', { emergency: false, reason: null, notifiedCount: 0 }),
  variant('sub-request-notice', { emergency: false, reason: 'Wedding', notifiedCount: 1 }),
  variant('sub-request-notice', { emergency: true, reason: null }),
  variant('sub-open-notice', { emergency: true }),
  variant('sub-claimed-notice', { untrainedDuties: 'Plunge Care' }),
  variant('sub-swap-offer-notice', { note: null }),
  variant('sub-swap-accepted-notice', {
    untrainedDuties: 'Plunge Care',
    untrainedOfferedDuties: 'Host',
  }),
  variant('sub-swap-accepted-notice', { untrainedOfferedDuties: 'Host' }),
  variant('weekly-shifts', { shifts: [] }),
  variant('weekly-shifts', {
    shifts: sample('weekly-shifts').shifts.slice(0, 1),
    offShiftDuties: [],
  }),
  variant('shift-request-decision', { decision: 'denied', reasonNote: 'Covered by Omar' }),
  variant('shift-request-decision', { reasonNote: 'Bring the keys' }),
  variant('hours-change-decision', { decision: 'denied', reasonNote: 'Too late' }),
  variant('hours-change-decision', { reasonNote: 'Thanks' }),
  variant('incident-reported', { injuredCount: 0, emsCalled: true }),
  variant('incident-reported', { injuredCount: 3 }),
  variant('schedule-lint', {
    cancelCount: 0,
    noticeCount: 1,
    resolvedCount: 0,
    overlaps: [],
    notices: sample('schedule-lint').notices.slice(0, 1),
  }),
  variant('schedule-lint', { fixCount: 0, resolvedCount: 3, fixes: [] }),
];

describe('the seeded email_templates rows', () => {
  it('has a row for every editable template and nothing else', () => {
    expect([...seeded.keys()].sort()).toEqual([...EDITABLE_TEMPLATE_KEYS].sort());
  });

  it.each(VARIANTS.map((v, i) => [`${v.key} #${i}`, v] as const))(
    'renders %s as the code template did',
    async (_, { key, props }) => {
      const entry = EMAIL_TEMPLATES[key] as unknown as {
        subject: (p: unknown) => string;
        Component: ComponentType<Record<string, unknown>>;
      };
      const old = createElement(entry.Component, props as unknown as Record<string, unknown>);
      const built = buildTemplateEmail(key, props as never, seededDoc(key));
      expect(built.subject).toBe(entry.subject(props));
      expect(await plain(built.element)).toBe(await plain(old));
      // The same links, untouched: no claim link tagged, no address turned into a link.
      expect(await addresses(built.element)).toEqual(await addresses(old));
    }
  );
});

describe('the catalog and the templates', () => {
  it.each(EDITABLE_TEMPLATE_KEYS)(
    '%s fills exactly the fields and slots the catalog lists',
    (key) => {
      const meta = TEMPLATE_CATALOG[key];
      const editable = EMAIL_TEMPLATES[key].editable as unknown as {
        values: (p: unknown) => Record<string, string>;
        slots?: Record<string, unknown>;
        background?: unknown;
      };
      expect(editable).toBeDefined();
      expect(Object.keys(editable.values(sample(key))).sort()).toEqual(
        Object.keys(meta.fields).sort()
      );
      expect(Object.keys(editable.slots ?? {}).sort()).toEqual(
        Object.keys(meta.slots ?? {}).sort()
      );
      expect(Boolean(editable.background)).toBe(Boolean(meta.autoBackground));
    }
  );
});
