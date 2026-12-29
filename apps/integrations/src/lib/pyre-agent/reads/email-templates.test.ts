// Pyre Agent's email template read: the /admin/email-templates grant, the
// list with live state and where each template's words are written, and one
// template rendered from its sample props (a real render) — from the stored
// words, with their revision and fields, for a template kept in the database.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listTemplates } from '@/lib/email/templates/list';
import { parseTemplateDoc } from '@/lib/email/templates/schema';
import { emailTemplatesRead, readEmailTemplates } from './email-templates';

/** The partner-verified row the migration seeds, as the store would load it. */
function seededPartnerVerified() {
  const dir = join(__dirname, '../../../../../supabase/migrations');
  const file = readdirSync(dir).find((f) => f.endsWith('_email_templates.sql'));
  if (!file) throw new Error('email_templates migration not found');
  const sql = readFileSync(join(dir, file), 'utf8');
  const rows = JSON.parse(sql.split('$seed$')[1] ?? '[]') as Array<Record<string, unknown>>;
  const row = rows.find((r) => r.key === 'partner-verified');
  const parsed = parseTemplateDoc('partner-verified', row);
  if (!parsed.ok) throw new Error(parsed.issues.join('; '));
  return {
    key: 'partner-verified',
    doc: parsed.doc,
    revision: 3,
    updatedAt: '2026-12-16T00:00:00Z',
    updatedBy: null,
  };
}

const READER = {
  email: 'me@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/email-templates'], source: 'db' as const },
};
const DB = {} as never;
const starter = {
  id: '7b0c0a52-0000-4000-8000-000000000001',
  name: 'Event announcement',
  content: {
    type: 'blocks' as const,
    subject: 'Join us',
    preview: '',
    background: 'clouds' as const,
    blocks: [],
  },
  updatedBy: null,
  updatedAt: '2026-12-22T00:00:00Z',
};
const arrangement = async () => ({
  sections: [{ id: 's1', name: 'Events', sort_order: 0 }],
  starters: [starter],
  templates: listTemplates(
    { isAdmin: false, pages: [] },
    { isLive: () => false, overrides: {} },
    [starter],
    [{ id: starter.id, section_id: 's1', sort_order: 0, description: 'For big events' }]
  ),
});
const gate = async () => ({ isLive: (key: string) => key === 'confirmation' });

describe('email template read', () => {
  it('is the /admin/email-templates page', () => {
    expect(emailTemplatesRead.canRead(READER.access)).toBe(true);
    expect(
      emailTemplatesRead.canRead({ isAdmin: false, pages: ['/admin/email'], source: 'db' })
    ).toBe(false);
  });

  it('lists every template, live or gated, and where its words live', async () => {
    const out = (await readEmailTemplates(
      DB,
      READER,
      {},
      {
        gate,
        arrangement,
        render: async () => ({ subject: '', text: '' }),
      }
    )) as { templates: Array<Record<string, unknown>> };
    expect(out.templates.find((t) => t.key === 'confirmation')).toMatchObject({
      key: 'confirmation',
      live: true,
      wordsIn: 'database',
      editable: true,
    });
    expect(out.templates.find((t) => t.key === 'admin-message')).toMatchObject({
      wordsWrittenOn: expect.stringMatching(/messages/),
    });
    expect(out.templates.find((t) => t.key === 'journey')).toMatchObject({
      live: false,
      wordsWrittenOn: expect.stringMatching(/journeys/),
    });
    expect(JSON.stringify(out)).not.toMatch(/whitelist":\s*\[/);
  });

  it('renders one template from its stored words, with their revision and fields', async () => {
    const out = (await readEmailTemplates(
      DB,
      READER,
      { key: 'partner-verified' },
      { gate, arrangement, load: async () => seededPartnerVerified() }
    )) as Record<string, unknown>;
    expect(out).toMatchObject({
      key: 'partner-verified',
      live: false,
      wordsIn: 'database',
      revision: 3,
      doc: { subject: expect.any(String) },
      fields: expect.objectContaining({ partnerName: expect.any(String) }),
    });
    expect(String(out.notes)).toMatch(/suggest_template_edit/);
    expect(String(out.subject)).toMatch(/verified/i);
    expect(String(out.text)).toMatch(/BFT Carytown/);
    expect(String(out.text)).not.toMatch(/<[a-z]+[\s>]/i);
  });

  it('falls back to the code version, and says so, when there are no stored words', async () => {
    const out = (await readEmailTemplates(
      DB,
      READER,
      { key: 'partner-verified' },
      { gate, arrangement, load: async () => null }
    )) as Record<string, unknown>;
    expect(out).toMatchObject({ wordsIn: 'code', editable: false });
    expect(String(out.text)).toMatch(/BFT Carytown/);
    expect(out).not.toHaveProperty('revision');
  });

  it('gives the team’s templates, and what sits where', async () => {
    const out = await readEmailTemplates(DB, READER, {}, { gate, arrangement });
    expect(out).toMatchObject({
      teamTemplates: [{ id: starter.id, description: 'For big events', subject: 'Join us' }],
      arrangement: [
        { section: null },
        { section: 'Events', templates: [{ id: starter.id, name: 'Event announcement' }] },
      ],
    });
    expect(
      await readEmailTemplates(DB, READER, { key: starter.id }, { gate, arrangement })
    ).toMatchObject({ content: starter.content, updatedAt: starter.updatedAt });
  });

  it('refuses an unknown key with the list', async () => {
    expect(
      await readEmailTemplates(
        DB,
        READER,
        { key: 'nope' },
        {
          gate,
          arrangement,
          render: async () => ({ subject: '', text: '' }),
        }
      )
    ).toMatchObject({ status: 404, error: expect.stringMatching(/confirmation/) });
  });
});
