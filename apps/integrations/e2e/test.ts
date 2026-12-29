// The integrations suite's `test`, built on @pyre/e2e-utils. Specs import
// from here, never from @playwright/test directly.

import {
  type APIRequestContext,
  type Locator,
  type Page,
  request as playwrightRequest,
} from '@playwright/test';
import {
  createTest,
  ensureAuthUser,
  expect,
  type MockOverride,
  mockServerClient,
  supabaseAdmin,
  uniqueEmail,
  waitForHydration,
} from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_URL, MOCK_URL, SUPABASE } from './env';
import { ADMIN, PASSWORD, type Role } from './roles';

const base = createTest({
  consoleAllowlist: [
    // Vite's dev client chatter.
    /\[vite\]/,
    // A Pyre Agent conversation's written title: the suite has no model
    // (AI_GATEWAY_API_KEY is blank), so asking for one answers 503, or 409
    // when the first question is not logged yet. The chat keeps the first
    // question as its name.
    /status of (409|503) .*\/api\/admin\/knowledge-history/,
    // Email previews are drawn in a frame that runs no scripts, and a run
    // that records a trace tries to add Playwright's own to it.
    /Blocked script execution in 'about:srcdoc'/,
  ],
});

/** An upstream failure for one test: `bodyIncludes` ties it to that test's own request. */
export type UpstreamFailure = Omit<MockOverride, 'bodyIncludes'> & {
  /** A string only this test's request carries (its unique email, an entity id in the path). */
  bodyIncludes: string;
  /** Defaults to 503. */
  status?: number;
};

interface Fixtures {
  db: SupabaseClient;
  /** An API client signed in as `role` (its saved session), closed when the test ends. */
  as: (role: Role) => Promise<APIRequestContext>;
  /**
   * A page signed in as `role` beside the test's own `page` (a second person
   * on the same device), with the same request blocking and error guard.
   */
  pageAs: (role: Role) => Promise<Page>;
  /**
   * Somebody on staff who is only this test's, with the Water page and
   * PASSWORD: for a test that reads their sign-in email or changes who they
   * are, which would trip over another copy of itself on a shared person.
   */
  person: { id: string; email: string };
  /**
   * Make upstream calls (Momence, Resend) fail for this test only. Each
   * failure is scoped to requests carrying `bodyIncludes` and removed when
   * the test ends, so tests running beside it never see it.
   */
  upstream: { fail: (failure: UpstreamFailure) => Promise<void> };
}

export const test = base.extend<Fixtures>({
  // Service-role client on the e2e stack: seed what a test needs, check what
  // the app wrote. Tests share one database, so seed under unique names
  // (uniqueEmail / uniqueTag) and never truncate.
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures need the destructuring
  db: async ({}, use) => {
    await use(supabaseAdmin(SUPABASE));
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures need the destructuring
  as: async ({}, use) => {
    const contexts: APIRequestContext[] = [];
    await use(async (role) => {
      if (!role.storageState) throw new Error(`${role.email} has no saved session`);
      const context = await playwrightRequest.newContext({
        baseURL: APP_URL,
        storageState: role.storageState,
      });
      contexts.push(context);
      return context;
    });
    await Promise.all(contexts.map((context) => context.dispose()));
  },
  pageAs: async ({ newPage }, use) => {
    await use(async (role) => {
      if (!role.storageState) throw new Error(`${role.email} has no saved session`);
      return newPage({ storageState: role.storageState });
    });
  },
  person: async ({ db, as, page }, use, testInfo) => {
    const email = uniqueEmail(testInfo, 'person');
    const userId = await ensureAuthUser(db, { email, password: PASSWORD, displayName: 'Sasha' });
    const { data } = await db
      .from('staff')
      .insert({ email, user_id: userId, display_name: 'Sasha', active: true, pages: [] })
      .select('id')
      .single()
      .throwOnError();
    const id = data.id as string;
    const admin = await as(ADMIN);
    // Through the app, which otherwise knows the roster as it was up to 30s ago.
    const given = await admin.patch('/api/admin/users', { data: { id, pages: ['/admin/water'] } });
    expect(given.status(), await given.text()).toBe(200);
    await use({ id, email });
    // An open page keeps asking on behalf of somebody who is about to go.
    await page.close();
    const removed = await admin.delete(`/api/admin/users?id=${id}`);
    expect(removed.status(), await removed.text()).toBe(200);
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures need the destructuring
  upstream: async ({}, use) => {
    const ids: string[] = [];
    await use({
      fail: async ({ status = 503, json, ...failure }) => {
        ids.push(
          await mock.override({
            status,
            json: json ?? { message: 'E2E upstream failure' },
            ...failure,
          })
        );
      },
    });
    await Promise.all(ids.map((id) => mock.removeOverride(id)));
  },
});

export {
  clickAndHydrate,
  expect,
  expectNoSidewaysScroll,
  waitForHydration,
} from '@pyre/e2e-utils';

/** Open a page and wait for its islands, so typing into a React form sticks. */
export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await waitForHydration(page);
}

/**
 * Hold what the page saves through `route` until `save()`, to look at
 * the row it shows meanwhile. `edit` changes the answer, for a list where the
 * saved row looks just like the pending one.
 */
export async function holdSave(
  page: Page,
  route: string,
  // biome-ignore lint/suspicious/noExplicitAny: whatever the route answers
  edit?: (answer: any) => void
): Promise<{ save: () => void }> {
  let save = () => {};
  const held = new Promise<void>((resolve) => {
    save = resolve;
  });
  await page.route(`**${route}`, async (request) => {
    if (request.request().method() === 'GET') return request.fallback();
    await held;
    if (!edit) return request.fallback();
    const response = await request.fetch();
    const json = await response.json();
    edit(json);
    await request.fulfill({ response, json });
  });
  return { save: () => save() };
}

/**
 * The saved row is drawn in the element the pending one was (a new one would
 * lose a tap in progress). Call while the save is held; `landed` finds, in
 * the row, something only the saved one shows.
 */
export async function expectSameRowOnceSaved(
  row: Locator,
  save: () => void,
  landed: (row: Locator) => Promise<void>
): Promise<void> {
  const pending = await row.elementHandle();
  save();
  await landed(row);
  expect(await pending?.evaluate((el) => el.isConnected), 'the same row, not a new one').toBe(true);
}

/** The mock upstreams' control API (requests received, overrides). */
export const mock = mockServerClient(MOCK_URL);

/** Open the dashboard's tool menu (the same control on desktop and phones). */
export async function openAdminMenu(page: Page) {
  await waitForHydration(page);
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  const menu = page.locator('#admin-menu');
  await expect(menu).toBeVisible();
  return menu;
}
