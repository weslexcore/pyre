// Every /api/admin route, found on disk, refuses the people it should:
// signed out, signed in without dashboard access, floor staff without the
// grant, and a page on another website using a signed-in person's cookies.
//
// Nothing to do for a new route: it is refused until someone says otherwise.
// If it is meant to be open to all staff or to the floor staff's pages, this
// spec fails until it is listed below, which is the moment to be sure of it.
//
// Refusals only, so an empty body is enough and nothing is written. What a
// permitted caller may do is each feature's own spec.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { APIRequestContext } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { ADMIN, EVERY_PAGE, ONE_BOARD, ROSTER_ONLY, STAFF } from './roles';
import { expect, test } from './test';

const ROUTES_DIR = fileURLToPath(new URL('../src/pages/api/admin/', import.meta.url));
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Every "METHOD route" the admin API has, e.g. "PATCH campaigns/[id]". */
const ENDPOINTS = (readdirSync(ROUTES_DIR, { recursive: true }) as string[])
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .flatMap((file) => {
    const source = readFileSync(`${ROUTES_DIR}${file}`, 'utf8');
    const route = file.replace(/(\/index)?\.ts$/, '');
    return METHODS.filter((method) =>
      new RegExp(
        `export (const|(async )?function) ${method}\\b|export \\{[^}]*\\b${method}\\b`
      ).test(source)
    ).map((method) => `${method} ${route}`);
  })
  .sort();

const MUTATIONS = ENDPOINTS.filter((endpoint) => !endpoint.startsWith('GET '));

/** Open to anyone with dashboard access, whatever pages they hold. */
const ANY_STAFF = [
  'DELETE message-replies',
  'DELETE push-subscriptions',
  'DELETE staff-avatar',
  'GET link-targets',
  'GET messages',
  'GET notification-prefs',
  'GET notifications',
  'GET search',
  'GET staff-avatar',
  'PATCH message-replies',
  'PATCH notifications',
  'PATCH staff-avatar',
  'PATCH suggestions',
  'POST message-acks',
  'POST message-replies',
  'POST push-subscriptions',
  'POST staff-avatar',
  'PUT notification-prefs',
  'PUT push-subscriptions',
  'PUT tool-pins',
];

/** Open to the floor staff's pages (STAFF_PAGES in roles.ts), beyond ANY_STAFF. */
const FLOOR_STAFF = [
  'GET classifications',
  'POST classifications',
  'DELETE guest-checkins',
  'DELETE guest-notes',
  'DELETE hours-change-requests',
  'DELETE inventory-order-receipts',
  'DELETE schedule-time-off',
  'DELETE shift-note-media',
  'DELETE shift-note-replies',
  'DELETE shift-notes',
  'DELETE shift-requests',
  'DELETE shift-sub',
  'DELETE water-tests',
  'GET calendar-feed',
  'GET cold-plunges',
  'GET guest-checkins',
  'GET guest-fields',
  'GET guest-momence',
  'GET guest-sessions',
  'GET guests',
  'GET incident-people',
  'GET inventory',
  'GET inventory-history',
  'GET inventory-orders',
  'GET mention-people',
  'GET schedule-board',
  'GET schedule-time-off',
  'GET shift-duties',
  'GET shift-note-media',
  'GET shift-note-replies',
  'GET shift-note-templates',
  'GET shift-notes',
  'GET shift-signups',
  'GET sop-media',
  'GET sop-runs',
  'GET sops',
  'GET water-tests',
  'PATCH duty-assignments',
  'PATCH guest-checkins',
  'PATCH guest-notes',
  'PATCH guests',
  'PATCH inventory',
  'PATCH schedule-time-off',
  'PATCH shift-note-replies',
  'PATCH shift-notes',
  'PATCH shift-sub',
  'PATCH shift-swap',
  'PATCH sop-runs',
  'PATCH staff-preferences',
  'PATCH water-tests',
  'POST calendar-feed',
  'POST guest-checkins',
  'POST guest-notes',
  'POST guests',
  'POST hours-change-requests',
  'POST inventory-order-receipts',
  'POST schedule-time-off',
  'POST shift-note-media',
  'POST shift-note-reactions',
  'POST shift-note-replies',
  'POST shift-notes',
  'POST shift-requests',
  'POST shift-sub',
  'POST shift-swap',
  'POST sop-assist',
  'POST sop-runs',
  'POST water-tests',
  'PUT sop-pins',
  'PUT sops',
];

/**
 * Needs a manage grant or admin on top of its page: refused to someone who
 * holds every page and neither.
 */
const MANAGERS_ONLY = [
  'DELETE cold-plunges',
  'DELETE duty-assignments',
  'DELETE guest-fields',
  'DELETE guests',
  'DELETE incidents',
  'DELETE inventory',
  'DELETE inventory-orders',
  'DELETE lost-found',
  'DELETE message-templates',
  'DELETE messages',
  'DELETE partners',
  'DELETE shift-assignments',
  'DELETE shift-duties',
  'DELETE shift-note-templates',
  'DELETE shifts',
  'DELETE sop-categories',
  'DELETE sop-runs',
  'DELETE sops',
  'GET check',
  'GET knowledge-log',
  'GET message-templates',
  'GET opening-hours',
  'GET pay-settings',
  'GET schedule-changes',
  'GET schedule-draft',
  'GET schedule-insights',
  'GET schedule-instructions',
  'GET schedule-settings',
  'PATCH cold-plunges',
  'PATCH guest-fields',
  'PATCH hours-change-requests',
  'PATCH inventory-orders',
  'PATCH message-templates',
  'PATCH messages',
  'PATCH partners',
  'PATCH shift-assignments',
  'PATCH shift-duties',
  'PATCH shift-note-templates',
  'PATCH shift-on-call',
  'PATCH shift-requests',
  'PATCH shifts',
  'PATCH sop-categories',
  'PATCH sops',
  'POST cold-plunges',
  'POST duty-assignments',
  'POST guest-fields',
  'POST inventory',
  'POST inventory-orders',
  'POST lost-found-notify',
  'POST message-templates',
  'POST messages',
  'POST newsletters/[id]/cancel',
  'POST newsletters/[id]/send',
  'POST opening-hours',
  'POST partner-requests',
  'POST partners',
  'POST referrals',
  'POST schedule-draft',
  'POST schedule-draft-refine',
  'POST schedule-instructions',
  'POST schedule-proposals',
  'POST schedule-settings',
  'POST shift-assignments',
  'POST shift-duties',
  'POST shift-note-templates',
  'POST shift-on-call',
  'POST shifts',
  'POST sop-categories',
  'POST sop-media',
  'POST sops',
  'POST sync-shifts',
  'PUT duty-training',
  'PUT pay-periods',
  'PUT pay-settings',
  'PUT sop-order',
];

/** Which gate applies is read from the request, so these are asked something in particular. */
const ASKING: Record<string, { query?: string; data?: Record<string, unknown> }> = {
  'GET classifications': { query: '?subject=shift_note' },
  'POST classifications': { data: { subject: 'shift_note' } },
  'GET mention-people': { query: '?page=/admin/shift-notes' },
};

/**
 * How many to ask at once. macOS queues 128 connections and refuses the rest,
 * for every test running beside this one too.
 */
const AT_ONCE = 10;

/** Call each endpoint with nothing in it, and say which did not answer `status`. */
async function notAnswering(
  status: number,
  endpoints: string[],
  api: APIRequestContext,
  headers: Record<string, string> = {}
): Promise<string[]> {
  const ask = async (endpoint: string): Promise<string | null> => {
    const [method, route] = endpoint.split(' ');
    const path = route.replace(/\[[^\]]+\]/g, '00000000-0000-4000-8000-000000000000');
    const { query = '', data = {} } = ASKING[endpoint] ?? {};
    const response = await api.fetch(`/api/admin/${path}${query}`, {
      method,
      headers,
      maxRedirects: 0,
      ...(method !== 'GET' && { data }),
    });
    return response.status() === status ? null : `${endpoint} answered ${response.status()}`;
  };
  const wrong: (string | null)[] = [];
  for (let i = 0; i < endpoints.length; i += AT_ONCE) {
    wrong.push(...(await Promise.all(endpoints.slice(i, i + AT_ONCE).map(ask))));
  }
  return wrong.filter((line) => line !== null);
}

test.describe('the admin API', { tag: DESKTOP_ONLY_TAG }, () => {
  test('is found', () => {
    expect(ENDPOINTS.length).toBeGreaterThan(200);
    const known = new Set(ENDPOINTS);
    expect(
      [...ANY_STAFF, ...FLOOR_STAFF, ...MANAGERS_ONLY].filter((endpoint) => !known.has(endpoint))
    ).toEqual([]);
  });

  test('refuses anyone signed out', async ({ request }) => {
    expect(await notAnswering(401, ENDPOINTS, request)).toEqual([]);
  });

  test('refuses someone signed in without dashboard access', async ({ as }) => {
    expect(await notAnswering(403, ENDPOINTS, await as(ROSTER_ONLY))).toEqual([]);
  });

  test('refuses floor staff everything not listed as theirs', async ({ as }) => {
    const theirs = new Set([...ANY_STAFF, ...FLOOR_STAFF]);
    const refused = ENDPOINTS.filter((endpoint) => !theirs.has(endpoint));
    expect(await notAnswering(403, refused, await as(STAFF))).toEqual([]);
  });

  test('refuses the manage side to someone who only holds the pages', async ({ as }) => {
    expect(await notAnswering(403, MANAGERS_ONLY, await as(EVERY_PAGE))).toEqual([]);
  });

  test('refuses reshaping boards and goals to someone given one board', async ({ as }) => {
    const reshaping = ENDPOINTS.filter((endpoint) =>
      /^(GET goals|POST (boards|goals|goal-kpis)|PUT board-order|(PATCH|DELETE) goals|DELETE goal-kpis)$/.test(
        endpoint
      )
    );
    expect(reshaping).toHaveLength(8);
    expect(await notAnswering(403, reshaping, await as(ONE_BOARD))).toEqual([]);
  });

  test('refuses changes sent from another website', async ({ as }) => {
    const headers = { origin: 'https://not-pyre.example' };
    expect(await notAnswering(403, MUTATIONS, await as(ADMIN), headers)).toEqual([]);
  });
});
