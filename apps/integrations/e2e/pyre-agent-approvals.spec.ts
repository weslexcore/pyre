// Approvals on a person's Pyre Agent settings (/admin/ask/settings): what they
// choose there decides whether a change the agent proposes is made at once or
// waits for Apply. The person is this test's own, so nobody else's agent
// starts applying things.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { expect, pyreOp, test } from './pyre-agent-helpers';
import { open } from './test';

test('auto-approve lets the agent change things at once, except what always asks', {
  tag: DESKTOP_ONLY_TAG,
}, async ({ newPage, request, db, marker, revocableScheduler: { email, client } }) => {
  const page = await newPage({ storageState: await client.storageState() });
  const remember = async (content: string) => {
    const { status, body } = await pyreOp(
      request,
      email,
      'propose',
      { kind: 'memory.create', content },
      marker
    );
    expect(status, JSON.stringify(body)).toBe(200);
    return (body.proposal as { status: string }).status;
  };
  const remembered = async () =>
    (
      await db
        .from('pyre_agent_memories')
        .select('content')
        .eq('owner_email', email)
        .order('created_at')
        .throwOnError()
    ).data?.map((row) => row.content);
  const saved = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/admin/agent-preferences') &&
        response.request().method() === 'PUT' &&
        response.ok()
    );

  try {
    // Until they say otherwise, everything waits.
    expect(await remember('Likes mornings')).toBe('pending');

    await open(page, '/admin/ask/settings');
    const auto = page.getByRole('switch', { name: /^Auto-approve/ });
    const memories = page.getByRole('checkbox', { name: /^New memory/ });
    await expect(auto).not.toBeChecked();
    const turnedOn = saved();
    await auto.check();
    await turnedOn;
    expect(await remember('Likes evenings')).toBe('applied');
    expect(await remembered()).toEqual(['Likes evenings']);

    await expect(memories).not.toBeChecked();
    const held = saved();
    await memories.check();
    await held;
    expect(await remember('Likes weekends')).toBe('pending');
    expect(await remembered()).toEqual(['Likes evenings']);

    // Kept for the next visit.
    await open(page, '/admin/ask/settings');
    await expect(auto).toBeChecked();
    await expect(memories).toBeChecked();
  } finally {
    // Before the person goes: an open page keeps asking on their behalf.
    await page.close();
    await db.from('pyre_agent_memories').delete().eq('owner_email', email);
    await db.from('pyre_agent_preferences').delete().eq('email', email);
  }
});
