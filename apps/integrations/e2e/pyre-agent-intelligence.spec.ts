// Which model Pyre Agent answers with: picked from an icon beside the
// microphone, or beside the paperclip in voice chat, sent with each question
// and kept for next time; chosen on a routine and sent with its runs; and
// compared on the question log.

import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

test.use({ storageState: ADMIN.storageState as string });

test('each question goes at the chosen intelligence, and the choice is kept', async ({
  page,
  marker,
}) => {
  await eve.script(marker, [{ answer: `First ${marker}.` }, { answer: `Second ${marker}.` }]);
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  const ask = async (text: string) => {
    await main.getByLabel('Your question').fill(text);
    await main.getByRole('button', { name: 'Send', exact: true }).click();
  };

  await ask(`One ${marker}`);
  await expect(main.getByText(`First ${marker}.`)).toBeVisible({ timeout: 30_000 });
  const { id } = await eve.knowledgeSession(marker);
  expect((await eve.session(id)).intelligence).toBe('high');

  // Escape closes the menu and changes nothing.
  await main.getByRole('button', { name: 'Intelligence: High' }).click();
  const menu = page.getByRole('menu', { name: 'Intelligence' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole('menuitemradio', { name: /^High/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await main.getByRole('button', { name: 'Intelligence: High' }).click();
  await menu.getByRole('menuitemradio', { name: /^Low/ }).click();
  await expect(menu).toBeHidden();
  await expect(main.getByRole('button', { name: 'Intelligence: Low' })).toBeVisible();

  await ask(`Two ${marker}`);
  await expect(main.getByText(`Second ${marker}.`)).toBeVisible({ timeout: 30_000 });
  expect((await eve.session(id)).intelligence).toBe('low');

  await page.reload();
  await expect(main.getByRole('button', { name: 'Intelligence: Low' })).toBeVisible();
});

test('voice chat has the same choice beside the paperclip, clear of the panel', async ({
  page,
}) => {
  // A microphone that hears nothing.
  await page.addInitScript(() => {
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', {
      configurable: true,
      value: async () => new AudioContext().createMediaStreamDestination().stream,
    });
  });
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
  const bar = main.getByTestId('voice-bar');
  await expect(bar.getByRole('button', { name: 'Attach files' })).toBeVisible();
  await bar.getByRole('button', { name: 'Intelligence: High' }).click();
  const menu = page.getByRole('menu', { name: 'Intelligence' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.getByRole('menuitemradio', { name: /^Medium/ }).click();
  await expect(bar.getByRole('button', { name: 'Intelligence: Medium' })).toBeVisible();

  // The text box shows it too.
  await bar.getByRole('button', { name: 'End voice chat' }).click();
  await expect(
    main.getByTestId('text-composer').getByRole('button', { name: 'Intelligence: Medium' })
  ).toBeVisible();
});

test('a routine runs on the model chosen for it', async ({ page, db, marker }) => {
  await eve.script(marker, [{ answer: `Checked ${marker}.` }]);
  const title = `Water check ${marker}`;
  try {
    await open(page, '/admin/ask/routines');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'New routine' }).click();
    await main.getByLabel('Name').fill(title);
    await main.getByLabel('What to ask Pyre Agent').fill(`Check the water log ${marker}`);
    await expect(main.getByLabel('Model')).toHaveValue('high');
    await main.getByLabel('Model').selectOption('low');
    await main.getByRole('button', { name: 'Create routine' }).click();

    const row = main.getByRole('listitem').filter({ hasText: title });
    await expect(row).toContainText('Haiku');
    // Saved with it, and changed on its own.
    await row.getByRole('button', { name: 'Edit' }).click();
    await expect(main.getByLabel('Model')).toHaveValue('low');
    await main.getByLabel('Model').selectOption('medium');
    await main.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(row).toContainText('Sonnet');

    await row.getByRole('button', { name: 'Run now' }).click();
    await expect(page.getByRole('main').getByText(`Checked ${marker}.`)).toBeVisible({
      timeout: 30_000,
    });
    expect((await eve.knowledgeSession(marker)).intelligence).toBe('medium');
  } finally {
    await db.from('pyre_agent_routines').delete().eq('title', title);
  }
});

test('the question log says which model answered and what it cost, helpers included', async ({
  page,
  db,
  marker,
}) => {
  const session = `log-${marker}`;
  const asked = Date.now() - 60_000;
  const row = {
    session_id: session,
    turn_id: 'turn_0',
    asked_by: ADMIN.email,
    viewer_scope: {},
    question: `Compare vendors ${marker}`,
    answer: 'Done.',
    status: 'answered',
    model: 'anthropic/claude-sonnet-5.5',
    asked_at: new Date(asked).toISOString(),
    answered_at: new Date(asked + 6000).toISOString(),
  };
  const call = { session_id: session, turn_id: 'turn_0', model: row.model, helper: null };
  try {
    expect((await db.from('knowledge_queries').insert(row)).error).toBeNull();
    const calls = await db.from('knowledge_model_calls').insert([
      { ...call, call_key: 'step:0', cost_usd: 0.02 },
      { ...call, call_key: 'step:1', cost_usd: 0.03 },
      {
        ...call,
        call_key: 'helper:a:0',
        cost_usd: 0.004,
        model: 'anthropic/claude-haiku-5.5',
        helper: 'Vendor prices',
      },
    ]);
    expect(calls.error).toBeNull();

    await open(page, '/admin/ask/log');
    const main = page.getByRole('main');
    const models = main.getByRole('table', { name: /Models over the last 30 days/ });
    await expect(models.getByRole('row', { name: /Sonnet 5\.5/ })).toContainText('$');

    const question = main.getByRole('button', { name: new RegExp(marker) });
    await expect(question).toContainText('Sonnet 5.5');
    await expect(question).toContainText('6.0 s');
    await expect(question).toContainText('$0.054');
    await question.click();
    await expect(main.getByText('Vendor prices · Haiku 5.5 · $0.0040')).toBeVisible();
  } finally {
    await db.from('knowledge_model_calls').delete().eq('session_id', session);
    await db.from('knowledge_queries').delete().eq('session_id', session);
  }
});
