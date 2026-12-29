// Stripe for Pyre Agent, end to end: an admin adds the key on Pyre Agent
// settings, where it goes in and never comes out; the agent and the artifacts
// it builds then read Stripe with it (mock-server/stripe.ts); and what a page
// shows depends on who is looking.
//
// There is one Stripe key for the whole app, so these take turns.

import type { Page } from '@playwright/test';
import { allowConsole } from '@pyre/e2e-utils';
import { SUPABASE } from './env';
import { STRIPE_KEYS } from './mock-server/stripe';
import { ask, eve, expect, openChat, test } from './pyre-agent-helpers';
import { ADMIN, EMAIL_EDITOR, PASSWORD } from './roles';
import { takeTurn } from './take-turns';
import { open } from './test';

const KEYS = '/api/admin/agent-api-keys';
const SETTINGS = '/admin/ask/settings';
const ARTIFACTS = '/api/admin/agent-artifacts';

test.use({ storageState: ADMIN.storageState as string });

/** A signed-in person's own access token, from Supabase Auth. */
async function signIn(email: string): Promise<string> {
  const response = await fetch(`${SUPABASE.apiUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SUPABASE.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const { access_token: token } = (await response.json()) as { access_token?: string };
  if (!token) throw new Error(`${email} could not sign in`);
  return token;
}

const section = (page: Page) => page.getByRole('region', { name: 'API keys' });

test.describe('the key', () => {
  // The browser noting the two keys refused on purpose.
  test.use({ consoleAllowlist: allowConsole(/status of 422/) });

  test('an admin adds, replaces and removes the Stripe key, and it is never shown', async ({
    page,
    pageAs,
    db,
  }) => {
    await takeTurn('api key', async () => {
      try {
        await page.request.delete(`${KEYS}?name=stripe`);
        await open(page, SETTINGS);
        const keys = section(page);
        await expect(keys.getByText('Not set')).toBeVisible();
        const save = keys.getByRole('button', { name: 'Save' });

        // The wrong kind, and one Stripe refuses, are not saved.
        await keys.getByLabel('Add a Stripe key').fill('sk_live_e2eCanChargeCards');
        await save.click();
        await expect(keys.getByText(/That is a secret key/)).toBeVisible();
        await keys.getByLabel('Add a Stripe key').fill('rk_live_e2eMistyped');
        await save.click();
        await expect(keys.getByText(/Stripe does not accept that key/)).toBeVisible();
        await expect(keys.getByText('Not set')).toBeVisible();

        // One that may not read everything is, and says what it lacks.
        await keys.getByLabel('Add a Stripe key').fill(STRIPE_KEYS.noDisputes);
        await save.click();
        await expect(keys.getByText(/may not read Disputes/)).toBeVisible();
        await expect(keys.getByText('rk_live_…es02')).toBeVisible();
        await expect(keys.getByText(new RegExp(`Set by ${ADMIN.displayName}`))).toBeVisible();

        await keys.getByLabel('Replace the Stripe key').fill(STRIPE_KEYS.full);
        await save.click();
        await expect(keys.getByText('rk_live_…0001')).toBeVisible();
        await expect(keys.getByText('Saved. Stripe accepts this key.')).toBeVisible();

        // It went in; nothing brings it out, and the row beside it has no key.
        const listed = await (await page.request.get(KEYS)).text();
        expect(listed).toContain('rk_live_…0001');
        expect(listed).not.toContain(STRIPE_KEYS.full);
        await page.reload();
        await expect(section(page).getByText('rk_live_…0001')).toBeVisible();
        expect(await page.content()).not.toContain(STRIPE_KEYS.full);
        const { data: row } = await db
          .from('pyre_agent_api_keys')
          .select('*')
          .eq('name', 'stripe')
          .single()
          .throwOnError();
        expect(JSON.stringify(row)).not.toContain(STRIPE_KEYS.full);

        // The function that decrypts it answers the app's own role alone: not
        // the key every browser has, nor somebody signed in.
        const other = await pageAs(EMAIL_EDITOR);
        await expect(
          db.rpc('read_pyre_agent_api_key', { p_name: 'stripe' }).then((r) => r.data)
        ).resolves.toBe(STRIPE_KEYS.full);
        for (const token of [SUPABASE.anonKey, await signIn(EMAIL_EDITOR.email)]) {
          const asked = await page.request.post(
            `${SUPABASE.apiUrl}/rest/v1/rpc/read_pyre_agent_api_key`,
            {
              headers: { apikey: SUPABASE.anonKey, Authorization: `Bearer ${token}` },
              data: { p_name: 'stripe' },
            }
          );
          expect([401, 403]).toContain(asked.status());
          expect(await asked.text()).not.toContain(STRIPE_KEYS.full);
        }

        // Someone with the page who is not an admin has no such section.
        await open(other, SETTINGS);
        await expect(other.getByRole('heading', { name: 'Voice' })).toBeVisible();
        await expect(section(other)).toHaveCount(0);
        expect((await other.request.get(KEYS)).status()).toBe(403);

        await section(page).getByRole('button', { name: 'Remove the Stripe key' }).click();
        await section(page).getByRole('button', { name: 'Remove', exact: true }).click();
        await expect(section(page).getByText('Not set')).toBeVisible();
        const { data: left } = await db.from('pyre_agent_api_keys').select('name').throwOnError();
        expect(left).toEqual([]);
      } finally {
        await page.request.delete(`${KEYS}?name=stripe`);
      }
    });
  });
});

test.describe('an artifact on Stripe', () => {
  // The frame's own policy speaking, and the refused read below.
  test.use({
    consoleAllowlist: allowConsole(/Content Security Policy/i, /Failed to load resource/i),
  });

  test('shows its owner everything, and people who are not admins the totals', async ({
    page,
    pageAs,
    marker,
  }) => {
    const title = `Takings ${marker}`;
    const answer = `Here are the takings ${marker}.`;
    const html = `
<h1>${title}</h1>
<p id="net">loading</p>
<p id="payouts">loading</p>
<script>
  pyre.live(async () => {
    const data = await pyre.read('stripe', { summary: { from: '2026-12-01', to: '2026-12-07' } });
    document.getElementById('net').textContent = 'Net ' + pyre.format.money(data.totals[0].net);
  }, { every: 300 });
  pyre.read('stripe', { path: '/v1/payouts' }).then(
    (data) => { document.getElementById('payouts').textContent = 'Payout ' + pyre.format.money(data.items[0].amount / 100); },
    (error) => { document.getElementById('payouts').textContent = 'refused: ' + error.message; }
  );
</script>`;
    await takeTurn('api key', async () => {
      try {
        const saved = await page.request.put(KEYS, {
          data: { name: 'stripe', value: STRIPE_KEYS.full },
        });
        expect(saved.ok(), await saved.text()).toBe(true);
        await eve.script(marker, [
          {
            calls: [{ tool: 'create_artifact', input: { title, kind: 'dashboard', html } }],
            answer,
          },
        ]);
        await openChat(page);
        await ask(page, `Build me a takings dashboard ${marker}`, answer);
        const card = page.getByRole('article', { name: title });
        const drawn = card.frameLocator('[data-testid="artifact-frame"]').frameLocator('iframe');
        await expect(drawn.getByText('Net $96.80')).toBeVisible({ timeout: 20_000 });
        await expect(drawn.getByText('Payout $96.80')).toBeVisible();

        const href = await card.getByRole('link', { name: 'Full page' }).getAttribute('href');
        const id = href?.split('/').pop() ?? '';
        const shared = await page.request.post(ARTIFACTS, {
          data: { action: 'share', id, email: EMAIL_EDITOR.email },
        });
        expect(shared.ok(), await shared.text()).toBe(true);

        const viewer = await pageAs(EMAIL_EDITOR);
        await open(viewer, `/admin/ask/artifacts/${id}`);
        const seen = viewer.frameLocator('[data-testid="artifact-frame"]').frameLocator('iframe');
        await expect(seen.getByText('Net $96.80')).toBeVisible({ timeout: 20_000 });
        await expect(seen.getByText(/refused: Only admins can see single payments/)).toBeVisible();
        // Nor by asking the route for something the page does not.
        const probe = await viewer.request.post(ARTIFACTS, {
          data: { action: 'read', id, source: 'stripe', input: { path: '/v1/customers' } },
        });
        expect(probe.status()).toBe(403);
        const both = await viewer.request.post(ARTIFACTS, {
          data: {
            action: 'read',
            id,
            source: 'stripe',
            input: { path: '/v1/customers', summary: { from: '2026-12-01', to: '2026-12-07' } },
          },
        });
        expect(both.status()).toBe(400);
      } finally {
        await page.request.delete(`${KEYS}?name=stripe`);
      }
    });
  });
});
