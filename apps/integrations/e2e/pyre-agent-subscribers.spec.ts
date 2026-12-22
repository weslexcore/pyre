// The mailing list from Pyre Agent: it reads who is on it and what they were
// sent, and proposes segments, tags, new people and unsubscribes, none of which
// happens until the person presses Apply, and then through the Subscribers
// page's own routes as them.
//
// The agent is the mock Eve app (mock-server/eve.ts): the chat turn is scripted
// as a tool call carried out through the app's real /api/agent/pyre; the rest
// call that route directly, as pyre-agents does.

import { DESKTOP_ONLY_TAG, uniqueEmail } from '@pyre/e2e-utils';
import { ask, eve, expect, openChat, pyreOp, test } from './pyre-agent-helpers';
import { ADMIN, EMAIL_EDITOR } from './roles';

const ACTIONS_API = '/api/admin/agent-actions';

test.describe('from the chat', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('reads the list, and changes it only when applied', async ({
    page,
    db,
    marker,
    request,
  }, testInfo) => {
    const source = `e2e-${crypto.randomUUID().slice(0, 12)}`;
    const name = `Seg ${marker}`.slice(0, 60);
    const mia = uniqueEmail(testInfo, 'mia');
    const sam = uniqueEmail(testInfo, 'sam');
    const added = uniqueEmail(testInfo, 'added');
    await db
      .from('newsletter_subscribers')
      .insert([
        { email: mia, first_name: 'Mia', source },
        { email: sam, first_name: 'Sam', source },
      ])
      .throwOnError();
    const read = async (op: string, input: Record<string, unknown>) => {
      const { status, body } = await pyreOp(request, ADMIN.email, op, input, marker);
      expect(status, JSON.stringify(body)).toBe(200);
      return body;
    };
    const change = async (input: Record<string, unknown>) => {
      const { proposal } = await read('propose', input);
      const response = await page.request.post(ACTIONS_API, {
        data: { id: (proposal as { id: string }).id, action: 'apply' },
      });
      expect(response.status(), await response.text()).toBe(200);
      const { action } = (await response.json()) as { action: Record<string, unknown> };
      expect(action).toMatchObject({ status: 'applied', error: null });
    };

    expect(await read('segments', { rules: { sources: [source] } })).toMatchObject({ people: 2 });
    try {
      await eve.script(marker, [
        {
          calls: [
            {
              tool: 'propose_new_segment',
              input: { name, rules: { sources: [source] }, rationale: 'Asked for in the chat' },
            },
          ],
          answer: `The segment is ready to apply ${marker}.`,
        },
      ]);
      await openChat(page);
      await ask(page, `Make a segment ${marker}`, `The segment is ready to apply ${marker}.`);
      const proposed = page.getByRole('region', { name: 'Proposed changes' });
      await expect(proposed).toContainText(`New segment: ${name}`);
      await expect(proposed).toContainText('2 people now');
      const unmade = await pyreOp(request, ADMIN.email, 'subscribers', { segment: name }, marker);
      expect(unmade.status).toBe(404);
      await proposed.getByRole('button', { name: 'Apply' }).click();
      await expect(proposed).toContainText('Applied', { timeout: 30_000 });

      // Everyone in it tagged, one person's name put right.
      await change({ kind: 'subscriber.change', segment: name, addTags: ['Warm'] });
      await change({ kind: 'subscriber.change', people: [mia], lastName: 'Lane' });
      expect(await read('subscribers', { email: mia })).toMatchObject({
        person: { name: 'Mia Lane', status: 'subscribed' },
        ourTags: ['warm'],
        segments: [name],
      });

      // Unsubscribed, and so no longer offered as someone to add.
      await change({ kind: 'subscriber.unsubscribe', people: [sam] });
      const { people } = await read('subscribers', { query: source, status: 'unsubscribed' });
      expect((people as { email: string }[]).map((person) => person.email)).toEqual([sam]);
      const back = { kind: 'subscriber.add', people: [{ email: sam }] };
      expect((await pyreOp(request, ADMIN.email, 'propose', back, marker)).status).toBe(422);

      await change({ kind: 'subscriber.add', people: [{ email: added, firstName: 'Ada' }] });
      await change({ kind: 'segment.change', segment: name, addPeople: [added] });
      expect(await read('subscribers', { email: added })).toMatchObject({
        person: { name: 'Ada' },
        segments: [name],
      });

      await change({ kind: 'segment.remove', segment: name });
      const { segments } = await read('segments', {});
      expect((segments as { name: string }[]).map((segment) => segment.name)).not.toContain(name);
    } finally {
      await db.from('newsletter_segments').delete().eq('name', name);
    }
  });

  test('is refused for someone without the Subscribers page', async ({ request, marker }) => {
    for (const [op, input] of [
      ['subscribers', {}],
      ['segments', {}],
      ['propose', { kind: 'subscriber.unsubscribe', people: ['a@e2e.test'] }],
      ['propose', { kind: 'segment.create', name: 'Mine', rules: { joinedWithinDays: 3 } }],
    ] as const) {
      const { status } = await pyreOp(request, EMAIL_EDITOR.email, op, { ...input }, marker);
      expect(status, op).toBe(403);
    }
  });
});
