// A person's own AI app connected to Pyre (/mcp), from the app being told to
// sign in to it being disconnected. The spec plays the app: it registers,
// sends the person to approve it, calls tools with its token, and suggests a
// change. Everything on Pyre's side is the real thing.

import { createHash, randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_URL } from './ports';
import { ADMIN, PASSWORD } from './roles';
import { expect, open, test } from './test';

/** Where the app gets its answer. Never really loaded: the browser is stopped there. */
const CALLBACK = 'https://assistant.e2e.test/callback';

interface Tokens {
  access_token: string;
  refresh_token: string;
}

/** Register an app as `name`, and make the address it sends a person to. */
async function register(request: APIRequestContext, name: string) {
  // Refused, and told where to learn how to sign in: how every MCP app starts.
  const refused = await request.post('/mcp', { data: {} });
  expect(refused.status()).toBe(401);
  const where = /resource_metadata="([^"]+)"/.exec(
    refused.headers()['www-authenticate'] ?? ''
  )?.[1];
  const resource = await (await request.get(where as string)).json();
  expect(resource.resource).toBe(`${APP_URL}/mcp`);
  const server = await (
    await request.get(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)
  ).json();

  const registered = await request.post(server.registration_endpoint, {
    data: { client_name: name, redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const clientId = (await registered.json()).client_id as string;
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: `state-${name}`,
    resource: resource.resource as string,
  };
  const swap = (code: string) =>
    request.post(server.token_endpoint, {
      form: {
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
      },
    });
  const refresh = (token: string) =>
    request.post(server.token_endpoint, {
      form: { grant_type: 'refresh_token', refresh_token: token, client_id: clientId },
    });
  return {
    params,
    connectUrl: `${server.authorization_endpoint}?${new URLSearchParams(params)}`,
    swap,
    refresh,
    revoke: (token: string) => request.post(server.revocation_endpoint, { form: { token } }),
  };
}

/** One MCP request with the app's token. */
async function mcp(
  request: APIRequestContext,
  token: string,
  method: string,
  params: Record<string, unknown> = {}
) {
  const response = await request.post('/mcp', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    data: { jsonrpc: '2.0', id: 1, method, params },
  });
  const text = await response.text();
  const message = /^data: (.*)$/m.exec(text)?.[1] ?? text;
  return { status: response.status(), body: message ? JSON.parse(message) : null };
}

/** Call a tool and read its answer. */
async function callTool(
  request: APIRequestContext,
  token: string,
  name: string,
  args: Record<string, unknown> = {}
) {
  const { status, body } = await mcp(request, token, 'tools/call', { name, arguments: args });
  expect(status, JSON.stringify(body)).toBe(200);
  const text = body.result.content[0].text as string;
  expect(body.result.isError ?? false, text).toBe(false);
  return JSON.parse(text);
}

/** An app connected as `role` without a browser: what the connect page's button does. */
async function connect(request: APIRequestContext, client: APIRequestContext, name: string) {
  const app = await register(request, name);
  const approved = await client.post('/api/admin/connected-apps', {
    data: { decision: 'approve', request: app.params },
  });
  expect(approved.status(), await approved.text()).toBe(200);
  const code = new URL((await approved.json()).redirect).searchParams.get('code') as string;
  const swapped = await app.swap(code);
  expect(swapped.status(), await swapped.text()).toBe(200);
  return { ...app, code, tokens: (await swapped.json()) as Tokens };
}

async function signIn(page: Page, email: string) {
  await page.getByRole('tab', { name: /password/i }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/** An inventory item of this test's own, with 3 in stock. */
async function towels(db: SupabaseClient, name: string): Promise<string> {
  const { data } = await db
    .from('inventory')
    .insert({ name, in_stock: 3, created_by: 'e2e' })
    .select('id')
    .single()
    .throwOnError();
  return data.id as string;
}

const stockOf = async (db: SupabaseClient, id: string) =>
  Number(
    (await db.from('inventory').select('in_stock').eq('id', id).single().throwOnError()).data
      ?.in_stock
  );

test('an app of your own suggests a change, and only you can make it', async ({
  page,
  request,
  db,
  as,
  person,
}, testInfo) => {
  const admin = await as(ADMIN);
  const given = await admin.patch('/api/admin/users', {
    data: { id: person.id, pages: ['/admin/ask', '/admin/inventory'] },
  });
  expect(given.status(), await given.text()).toBe(200);
  // Even for somebody who lets Pyre Agent change things at once.
  await db
    .from('pyre_agent_preferences')
    .insert({ email: person.email, auto_approve: true, always_ask: [] })
    .throwOnError();
  const itemName = uniqueTag(testInfo, 'E2E towels');
  const itemId = await towels(db, itemName);
  const appName = uniqueTag(testInfo, 'Assistant');
  const app = await register(request, appName);

  // Signed out: sign in first, and come back to the same question.
  await page.route(`${CALLBACK}**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Back in the app</title>' })
  );
  await open(page, app.connectUrl);
  await signIn(page, person.email);
  await expect(page.getByRole('heading', { name: `Connect “${appName}” to Pyre?` })).toBeVisible();
  await expect(page.getByText('assistant.e2e.test')).toBeVisible();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.waitForURL(`${CALLBACK}**`);
  const back = new URL(page.url()).searchParams;
  expect(back.get('state')).toBe(app.params.state);
  const swapped = await app.swap(back.get('code') as string);
  expect(swapped.status(), await swapped.text()).toBe(200);
  const { access_token: token, refresh_token: refreshToken } = (await swapped.json()) as Tokens;

  // It is offered what they hold, and nothing else.
  const listed = await mcp(request, token, 'tools/list');
  const names = (listed.body.result.tools as { name: string }[]).map((tool) => tool.name);
  expect(names).toContain('propose_inventory_update');
  expect(names).not.toContain('get_water_log');

  const found = await callTool(request, token, 'get_inventory', { query: itemName });
  expect(JSON.stringify(found)).toContain(itemId);
  const proposed = await callTool(request, token, 'propose_inventory_update', {
    itemId,
    inStock: 11,
    rationale: 'Counted out loud in the app.',
  });
  expect(await stockOf(db, itemId)).toBe(3);

  // The link opens the one change, and Apply makes it, as them.
  await open(page, proposed.applyUrl);
  await expect(page.getByText(`Suggested by ${appName}`)).toBeVisible();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Applied')).toBeVisible();
  expect(await stockOf(db, itemId)).toBe(11);

  // All of it is on the record: what the app did, and what they did about it.
  await open(page, '/admin/ask/apps');
  const record = page.getByRole('region', { name: 'What they did' });
  await expect(record.getByText('Suggested; you applied it')).toBeVisible();
  await expect(record.getByText(`${appName}: Inventory`, { exact: true })).toBeVisible();
  const { data: calls } = await db
    .from('connected_app_calls')
    .select('tool, outcome, action_id')
    .eq('owner_email', person.email)
    .order('created_at')
    .throwOnError();
  expect(calls).toEqual([
    { tool: 'get_inventory', outcome: 'ok', action_id: null },
    { tool: 'propose_inventory_update', outcome: 'ok', action_id: expect.any(String) },
  ]);

  // Nobody can take it off the record, not even the app's own database role.
  const erased = await db.from('connected_app_calls').delete().eq('owner_email', person.email);
  expect(erased.error?.message).toContain('cannot be deleted');

  // Disconnected, neither of its tokens is any good.
  await page.getByRole('button', { name: `Disconnect ${appName}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByText('No apps are connected.')).toBeVisible();
  expect((await mcp(request, token, 'tools/list')).status).toBe(401);
  expect((await app.refresh(refreshToken)).status()).toBe(400);

  await db.from('pyre_agent_preferences').delete().eq('email', person.email);
  await db.from('inventory').delete().eq('id', itemId);
});

test.describe('the sign-in behind it', { tag: DESKTOP_ONLY_TAG }, () => {
  test('a token opens the tools and nothing else', async ({ request, as }, testInfo) => {
    const { tokens, revoke } = await connect(request, await as(ADMIN), uniqueTag(testInfo, 'App'));
    expect((await mcp(request, tokens.access_token, 'tools/list')).status).toBe(200);
    const headers = { Authorization: `Bearer ${tokens.access_token}` };
    expect((await request.get('/api/admin/connected-apps', { headers })).status()).toBe(401);
    // A refresh token is not an access token.
    expect((await mcp(request, tokens.refresh_token, 'tools/list')).status).toBe(401);
    await revoke(tokens.refresh_token);
  });

  test('a refresh gives new tokens, and giving one back ends it', async ({
    request,
    as,
  }, testInfo) => {
    const app = await connect(request, await as(ADMIN), uniqueTag(testInfo, 'App'));
    const refreshed = await app.refresh(app.tokens.refresh_token);
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    const next = (await refreshed.json()) as Tokens;
    expect((await mcp(request, next.access_token, 'tools/list')).status).toBe(200);

    expect((await app.revoke(next.refresh_token)).status()).toBe(200);
    expect((await mcp(request, next.access_token, 'tools/list')).status).toBe(401);
  });

  test('an app loses what its person loses', async ({ request, as, person }, testInfo) => {
    const admin = await as(ADMIN);
    const grant = async (pages: string[]) => {
      const saved = await admin.patch('/api/admin/users', { data: { id: person.id, pages } });
      expect(saved.status(), await saved.text()).toBe(200);
    };
    const offered = async (token: string) => {
      const { status, body } = await mcp(request, token, 'tools/list');
      return status === 200
        ? (body.result.tools as { name: string }[]).map((tool) => tool.name)
        : status;
    };
    await grant(['/admin/ask', '/admin/inventory']);
    const signedIn = await request.post('/api/auth/password', {
      data: { email: person.email, password: PASSWORD },
    });
    expect(signedIn.status(), await signedIn.text()).toBe(200);
    const { tokens } = await connect(request, request, uniqueTag(testInfo, 'App'));
    expect(await offered(tokens.access_token)).toContain('get_inventory');

    await grant(['/admin/ask']);
    expect(await offered(tokens.access_token)).toEqual([]);
    await grant([]);
    expect(await offered(tokens.access_token)).toBe(403);
  });

  test('a code used twice ends the connection it made', async ({ request, as }, testInfo) => {
    const app = await connect(request, await as(ADMIN), uniqueTag(testInfo, 'App'));
    expect((await app.swap(app.code)).status()).toBe(400);
    expect((await mcp(request, app.tokens.access_token, 'tools/list')).status).toBe(401);
  });
});
