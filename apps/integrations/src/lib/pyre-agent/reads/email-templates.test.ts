// Pyre Agent's email template read: the /admin/email-templates grant, the
// list with live state and where each template's words are written, and one
// template rendered from its sample props (a real render).

import { describe, expect, it } from 'vitest';
import { emailTemplatesRead, readEmailTemplates } from './email-templates';

const READER = {
  email: 'me@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/email-templates'], source: 'db' as const },
};
const DB = {} as never;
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
        render: async () => ({ subject: '', text: '' }),
      }
    )) as { templates: Array<Record<string, unknown>> };
    expect(out.templates.find((t) => t.key === 'confirmation')).toEqual({
      key: 'confirmation',
      live: true,
      wordsIn: 'code',
    });
    expect(out.templates.find((t) => t.key === 'journey')).toMatchObject({
      live: false,
      wordsWrittenOn: expect.stringMatching(/journeys/),
    });
    expect(JSON.stringify(out)).not.toMatch(/whitelist":\s*\[/);
  });

  it('renders one template from its sample props as subject and text', async () => {
    const out = (await readEmailTemplates(
      DB,
      READER,
      { key: 'partner-verified' },
      {
        gate,
        render: (await import('./email-templates')).defaultTemplateRenderer,
      }
    )) as Record<string, unknown>;
    expect(out).toMatchObject({ key: 'partner-verified', live: false, wordsIn: 'code' });
    expect(String(out.subject)).toMatch(/verified/i);
    expect(String(out.text)).toMatch(/BFT Carytown/);
    expect(String(out.text)).not.toMatch(/<[a-z]+[\s>]/i);
  });

  it('refuses an unknown key with the list', async () => {
    expect(
      await readEmailTemplates(
        DB,
        READER,
        { key: 'nope' },
        {
          gate,
          render: async () => ({ subject: '', text: '' }),
        }
      )
    ).toMatchObject({ status: 404, error: expect.stringMatching(/confirmation/) });
  });
});
