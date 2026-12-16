// email_template.edit: the payload check, and the handler's revision check,
// staff-email gate and retry idempotency, against a stubbed template store.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailTemplateRow } from '@/lib/db';
import { describeSuggestion, parsePayload } from '../types';

const store = vi.hoisted(() => ({
  row: null as EmailTemplateRow | null,
  saves: [] as unknown[],
}));
const accessOf = vi.hoisted(() => ({
  value: { isAdmin: false, pages: ['/admin/email-templates'], source: 'db' } as unknown,
}));

vi.mock('@/lib/email/templates/store', async (orig) => {
  const actual = await orig<typeof import('@/lib/email/templates/store')>();
  return {
    ...actual,
    getTemplateRow: async () => store.row,
    saveTemplate: async (key: string, input: unknown, actor: string) => {
      store.saves.push({ key, input, actor });
      return { ok: true, row: { ...store.row, revision: (store.row?.revision ?? 0) + 1 } };
    },
  };
});
vi.mock('@/lib/auth/access', () => ({ getAccess: async () => accessOf.value }));

const { emailTemplateEdit } = await import('./email-template-edit');

const DOC = {
  subject: 'Your {{partnerName}} discount is live',
  preheader: '',
  content: {
    background: 'clouds',
    blocks: [{ type: 'paragraph', text: 'Hi {{firstName}}, you get {{discountPercent}}% off.' }],
  },
};
const row = (revision: number, subject = 'Old subject'): EmailTemplateRow =>
  ({
    key: 'partner-verified',
    subject,
    preheader: '',
    content: DOC.content,
    revision,
    updated_by: null,
    updated_at: '2026-12-16T00:00:00Z',
  }) as EmailTemplateRow;
const DB = {} as never;
const context = () => ({ actor: 'owner@pyresauna.com' }) as never;

function parsed(raw: unknown) {
  const out = parsePayload('email_template.edit', raw);
  if (!out.ok) throw new Error(out.error);
  return out.value;
}

beforeEach(() => {
  store.row = row(2);
  store.saves = [];
  accessOf.value = { isAdmin: false, pages: ['/admin/email-templates'], source: 'db' };
});

describe('email_template.edit payload', () => {
  it('takes a whole doc for an editable template, made against a revision', () => {
    expect(parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC })).toMatchObject({
      key: 'partner-verified',
      baseRevision: 2,
      doc: { subject: DOC.subject },
      previousDoc: null,
    });
  });

  it('refuses unknown keys, fields and missing sections in words the model can act on', () => {
    expect(
      parsePayload('email_template.edit', { key: 'journey', baseRevision: 1, doc: DOC })
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/editable template key/),
    });
    expect(
      parsePayload('email_template.edit', {
        key: 'partner-verified',
        baseRevision: 1,
        doc: { ...DOC, subject: 'Hi {{nickname}}' },
      })
    ).toMatchObject({ ok: false, error: expect.stringMatching(/nickname/) });
    expect(
      parsePayload('email_template.edit', {
        key: 'weekly-shifts',
        baseRevision: 1,
        doc: DOC,
      })
    ).toMatchObject({ ok: false, error: expect.stringMatching(/Shifts and duties section/) });
  });

  it('is described by the template name', () => {
    expect(describeSuggestion('email_template.edit', { key: 'partner-verified' })).toBe(
      'Edit email: Partner discount live'
    );
  });
});

describe('email_template.edit handler', () => {
  it('refuses an edit someone has overtaken', async () => {
    store.row = row(3);
    const payload = parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC });
    expect(await emailTemplateEdit.validate(DB, payload)).toMatchObject({ ok: false, status: 409 });
  });

  it('refuses an edit that changes nothing', async () => {
    store.row = row(2, DOC.subject);
    const payload = parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC });
    expect(await emailTemplateEdit.validate(DB, payload)).toMatchObject({ ok: false, status: 422 });
  });

  it('records the words as they stood and targets the template', async () => {
    const payload = parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC });
    expect(await emailTemplateEdit.validate(DB, payload)).toMatchObject({
      ok: true,
      payload: { previousDoc: { subject: 'Old subject' } },
      target: { type: 'email_template', id: 'partner-verified' },
    });
  });

  it('saves against the revision, as the approver', async () => {
    const payload = parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC, note: 'warmer' });
    expect(await emailTemplateEdit.apply(DB, payload, context())).toMatchObject({
      resultType: 'email_template',
      resultId: 'partner-verified',
      href: '/admin/email-templates/partner-verified',
    });
    expect(store.saves).toEqual([
      {
        key: 'partner-verified',
        input: expect.objectContaining({ baseRevision: 2, note: 'Pyre Agent suggestion: warmer' }),
        actor: 'owner@pyresauna.com',
      },
    ]);
  });

  it('does not save twice on a retry', async () => {
    store.row = row(3, DOC.subject);
    const payload = parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC });
    await emailTemplateEdit.apply(DB, payload, context());
    expect(store.saves).toEqual([]);
  });

  it('leaves staff emails to admins', async () => {
    store.row = { ...row(1), key: 'sub-open-notice' } as EmailTemplateRow;
    const payload = {
      key: 'sub-open-notice' as const,
      baseRevision: 1,
      doc: DOC as never,
      note: '',
      previousDoc: null,
    };
    await expect(emailTemplateEdit.apply(DB, payload, context())).rejects.toThrow(/admins only/);
    accessOf.value = { isAdmin: true, pages: ['/admin/email-templates'], source: 'db' };
    await emailTemplateEdit.apply(DB, payload, context());
    expect(store.saves).toHaveLength(1);
  });

  it('needs the Email Templates page to apply', async () => {
    accessOf.value = { isAdmin: false, pages: ['/admin/journeys'], source: 'db' };
    const payload = parsed({ key: 'partner-verified', baseRevision: 2, doc: DOC });
    await expect(emailTemplateEdit.apply(DB, payload, context())).rejects.toThrow(
      /Email Templates page/
    );
  });
});
