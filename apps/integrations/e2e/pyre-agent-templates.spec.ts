// Templates from Pyre Agent: it makes one, rewrites and describes it, and files
// it, each as a proposal that nothing applies until the person presses Apply,
// and then through the page's own routes as them.
//
// The agent is the mock Eve app (mock-server/eve.ts): the chat turn is scripted
// as a tool call carried out through the app's real /api/agent/pyre; the rest
// call that route directly, as pyre-agents does.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { ask, eve, expect, openChat, pyreOp, test } from './pyre-agent-helpers';
import { ADMIN, EMAIL_EDITOR } from './roles';

const ACTIONS_API = '/api/admin/agent-actions';

const content = (subject: string) => ({
  type: 'blocks',
  subject,
  preview: '',
  background: 'clouds',
  blocks: [
    { type: 'heading', text: 'Hi {{firstName|there}},' },
    { type: 'paragraph', text: 'The sauna is warm.' },
  ],
});

test.describe('from the chat', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('makes a template, then changes and files it, only when applied', async ({
    page,
    db,
    marker,
    request,
  }) => {
    const name = `Event ${marker}`.slice(0, 80);
    const section = `Folder ${marker}`.slice(0, 60);
    const starters = async () =>
      (
        await db
          .from('email_starters')
          .select('id, name, content, updated_at')
          .eq('name', name)
          .throwOnError()
      ).data as { id: string; content: { subject: string } }[];
    const propose = async (input: Record<string, unknown>) => {
      const { status, body } = await pyreOp(request, ADMIN.email, 'propose', input, marker);
      expect(status, JSON.stringify(body)).toBe(200);
      return (body.proposal as { id: string }).id;
    };
    const apply = async (id: string) => {
      const response = await page.request.post(ACTIONS_API, { data: { id, action: 'apply' } });
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { action: { status: string; error: string | null } })
        .action;
    };
    try {
      await eve.script(marker, [
        {
          calls: [
            {
              tool: 'propose_new_template',
              input: {
                name,
                description: `For events ${marker}`,
                content: content('Join us'),
                rationale: 'Asked for in the chat',
              },
            },
          ],
          answer: `The template is ready to apply ${marker}.`,
        },
      ]);
      await openChat(page);
      await ask(
        page,
        `Make an event template ${marker}`,
        `The template is ready to apply ${marker}.`
      );
      const proposed = page.getByRole('region', { name: 'Proposed changes' });
      await expect(proposed).toContainText(`New email template: ${name}`);
      expect(await starters()).toHaveLength(0);
      await proposed.getByRole('button', { name: 'Apply' }).click();
      await expect(proposed).toContainText('Applied', { timeout: 30_000 });
      const [made] = await starters();
      expect(made.content.subject).toBe('Join us');

      // Read whole, rewritten against the version read, and described.
      const read = await pyreOp(request, ADMIN.email, 'email_templates', { key: made.id });
      expect(read.body).toMatchObject({ description: `For events ${marker}` });
      const change = {
        kind: 'email_template.change',
        template: made.id,
        content: content('Save the date'),
        baseUpdatedAt: read.body.updatedAt,
        description: `For big events ${marker}`,
      };
      expect(await apply(await propose(change))).toMatchObject({ status: 'applied', error: null });
      expect((await starters())[0].content.subject).toBe('Save the date');
      const stale = await pyreOp(
        request,
        ADMIN.email,
        'propose',
        { ...change, content: content('Too late') },
        marker
      );
      expect(stale.status).toBe(422);

      // Filed into a section the same proposal makes.
      const filed = await propose({
        kind: 'email_template_section.change',
        createSections: [section],
        place: [{ section, templates: [made.id] }],
      });
      expect(await apply(filed)).toMatchObject({ status: 'applied', error: null });
      const { data: place } = await db
        .from('email_template_places')
        .select('description, email_template_sections(name)')
        .eq('id', made.id)
        .single()
        .throwOnError();
      expect(place).toMatchObject({
        description: `For big events ${marker}`,
        email_template_sections: { name: section },
      });
    } finally {
      await db.from('email_starters').delete().eq('name', name);
      await db.from('email_template_sections').delete().eq('name', section);
    }
  });

  test('is refused for someone without the Templates page', async ({ request, marker }) => {
    for (const input of [
      { kind: 'email_template.create', name: 'Mine', content: content('Hello') },
      { kind: 'email_template.change', template: 'confirmation', description: 'Mine' },
      { kind: 'email_template_section.change', createSections: ['Mine'] },
    ]) {
      const { status } = await pyreOp(request, EMAIL_EDITOR.email, 'propose', input, marker);
      expect(status, input.kind).toBe(403);
    }
  });
});
