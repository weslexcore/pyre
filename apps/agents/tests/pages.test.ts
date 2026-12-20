// Showing the person a page: the agent side only asks. What it owns is that
// nothing but a dashboard address reaches the integrations app (which checks
// the person's grant), that the email comes from the scope, and that a
// conversation nobody is watching opens nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
    status: 200,
    body: { open: { url: '/admin/schedule', title: 'Staff Schedule' } } as Record<string, unknown>,
  })
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { areaOf } = await import('../agent/lib/knowledge/boards');
const { dashboardPath, listPages, openPage } = await import('../agent/lib/knowledge/pages');
const { scheduleUrl, shiftNoteUrl, siteUrl } = await import('../agent/lib/knowledge/urls');
const { knowledgeInstructionsFor } = await import('../agent/lib/prompts/knowledge');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

// No page grant beyond Pyre Agent itself: the directory is still theirs to read.
const PERSON = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com' };

beforeEach(() => postAgentApi.mockClear());

describe('dashboardPath', () => {
  it('keeps a path and cuts a dashboard link down to one', () => {
    expect(dashboardPath('/admin/schedule?view=week&date=2026-12-21')).toBe(
      '/admin/schedule?view=week&date=2026-12-21'
    );
    expect(dashboardPath(scheduleUrl('2026-12-21'))).toBe(
      '/admin/schedule?view=week&date=2026-12-21'
    );
    expect(dashboardPath(siteUrl(''))).toBe('/admin');
  });

  it('has no path for another site', () => {
    expect(dashboardPath('https://example.com/admin/schedule')).toBeNull();
    expect(dashboardPath(`${siteUrl('')}.example.com/admin`)).toBeNull();
    expect(dashboardPath('//example.com/admin')).toBeNull();
    expect(dashboardPath('admin/schedule')).toBeNull();
  });
});

describe('open_page', () => {
  it('needs no page grant of its own', () => {
    expect(areaOf('pages')).toBe('any');
    expect(areaOf('open_page')).toBe('any');
  });

  it('asks the integrations app as the person, with the path only', async () => {
    const result = await openPage(PERSON, { url: scheduleUrl('2026-12-21') }, true);
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'sam@pyresauna.com',
        sessionId: null,
        op: 'open_page',
        input: { url: '/admin/schedule?view=week&date=2026-12-21' },
      },
      undefined
    );
    expect(result.open).toEqual({ url: '/admin/schedule', title: 'Staff Schedule' });
    expect(String(result.note)).toContain('cannot see the page');
  });

  it('sends the words to highlight along', async () => {
    await openPage(PERSON, { url: '/admin/schedule/timesheet', highlight: ' Sam Rivera ' }, true);
    expect(postAgentApi.mock.calls[0]?.[1]).toMatchObject({
      op: 'open_page',
      input: { url: '/admin/schedule/timesheet', highlight: 'Sam Rivera' },
    });
  });

  it('links a shift and a shift note, not just their pages', () => {
    const shift = '11111111-2222-4333-8444-555555555555';
    expect(dashboardPath(scheduleUrl('2026-12-21', shift))).toBe(
      `/admin/schedule?view=week&date=2026-12-21&shift=${shift}`
    );
    expect(dashboardPath(shiftNoteUrl(shift))).toBe(`/admin/shift-notes#note-${shift}`);
    expect(dashboardPath(shiftNoteUrl('not-an-id'))).toBe('/admin/shift-notes');
  });

  it('refuses another site before the network', async () => {
    const result = await openPage(PERSON, { url: 'https://example.com/admin' }, true);
    expect(String(result.error)).toContain('Only pages of the Pyre dashboard');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('opens nothing when nobody is watching', async () => {
    const result = await openPage(PERSON, { url: '/admin/schedule' }, false);
    expect(String(result.error)).toContain('Nobody is watching');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('passes the refusal on when the person does not hold the page', async () => {
    postAgentApi.mockResolvedValueOnce({ status: 403, body: { error: 'does not hold that page' } });
    expect(await openPage(PERSON, { url: '/admin/inventory' }, true)).toEqual({
      error: 'does not hold that page',
    });
  });

  it('reads the directory as the person', async () => {
    await listPages(PERSON);
    expect(postAgentApi.mock.calls[0]?.[1]).toMatchObject({ op: 'pages', email: PERSON.email });
  });
});

describe('the prompt', () => {
  it('tells the agent when to open a page, and that opening is not answering', () => {
    const prompt = knowledgeInstructionsFor('2026-12-19');
    expect(prompt).toContain('## Showing pages');
    expect(prompt).toContain('`open_page`');
    expect(prompt).toContain('Opening a page is not the answer');
  });
});
