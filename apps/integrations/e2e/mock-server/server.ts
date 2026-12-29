// Mock upstreams for the integrations E2E suite. Started by Playwright's
// webServer (see playwright.config.ts) before `astro dev`, which is pointed
// here by e2e/env.ts:
//
//   /momence/api/v1/*   Momence v1 host-token API (Events)
//   /momence/api/v2/*   Momence v2 host API, including its OAuth token, with
//                       members, sessions, bookings and tags specs add at
//                       runtime (momence-world.ts, driven by e2e/momence.ts)
//   /mailchimp/3.0/*    Mailchimp's audience members (mailchimp.ts)
//   /site/*             the landing site's events and blog feeds
//   /resend/*           Resend: records every email; specs read them back
//                       through mockServerClient(MOCK_URL).requests()
//   /stripe/*           Stripe: reads only, with the key a spec saved (stripe.ts)
//   /agents/*           pyre-agents (the Eve app): sessions the app opens,
//                       scripted by specs (eve.ts, driven by e2e/eve.ts)
//
// Every route is explicit. A request nothing here answers gets a 404 and is
// recorded as unexpected; the run fails on any (e2e/global-teardown.ts), so a
// wrong path or an operation the mock doesn't know never passes as an empty
// success. Each upstream checks its credentials and the fields that matter,
// answering the way the real service does when they're wrong.
//
// A spec makes one upstream call fail with the `upstream` fixture
// (e2e/test.ts), scoped to its own request so parallel tests are unaffected.
//
// Supabase is not mocked: the suite runs against a real local stack.
// Run on its own with `yarn workspace @pyre/integrations e2e:mock`.

import { fileURLToPath } from 'node:url';
import { type MockRequest, type MockResponse, runMockServer } from '@pyre/e2e-utils/server';
import { MOCK_PORT } from '../ports';
import { eveRoutes } from './eve';
import { mailchimpRoutes } from './mailchimp';
import { momenceEvents } from './momence-fixtures';
import { ACCESS_TOKEN, momenceWorld } from './momence-world';
import { stripeRoutes } from './stripe';

// The credentials e2e/env.ts gives the app.
const MOMENCE = { hostId: 'e2e', token: 'e2e', clientId: 'e2e', clientSecret: 'e2e' };
const RESEND_KEY = 're_e2e';

/** The OAuth token endpoint takes a form body: a password or refresh grant. */
function issueToken({ body }: MockRequest): MockResponse {
  const form = new URLSearchParams(typeof body === 'string' ? body : '');
  const invalid = (error: string): MockResponse => ({ status: 400, json: { error } });
  if (
    form.get('client_id') !== MOMENCE.clientId ||
    form.get('client_secret') !== MOMENCE.clientSecret
  ) {
    return { status: 401, json: { error: 'invalid_client' } };
  }
  const grant = form.get('grant_type');
  if (grant === 'password') {
    if (!form.get('username') || !form.get('password')) return invalid('invalid_request');
  } else if (grant === 'refresh_token') {
    if (form.get('refresh_token') !== 'e2e-refresh') return invalid('invalid_grant');
  } else {
    return invalid('unsupported_grant_type');
  }
  return {
    json: { access_token: ACCESS_TOKEN, refresh_token: 'e2e-refresh', expires_in: 3600 },
  };
}

const missingKey: MockResponse = {
  status: 401,
  json: { name: 'missing_api_key', message: 'Missing API key' },
};

/** Resend's checks on a send: the API key, then the fields every email needs. */
function resendProblem(headers: MockRequest['headers'], email: unknown): MockResponse | null {
  if (headers.authorization !== `Bearer ${RESEND_KEY}`) return missingKey;
  const { from, to, subject, html, text } = (email ?? {}) as Record<string, unknown>;
  const recipients = [to]
    .flat()
    .filter((r): r is string => typeof r === 'string' && r.includes('@'));
  const missing = [
    !from && 'from',
    recipients.length === 0 && 'to',
    !subject && 'subject',
    !html && !text && 'html or text',
  ].filter(Boolean);
  return missing.length > 0
    ? { status: 422, json: { name: 'validation_error', message: `Missing ${missing.join(', ')}` } }
    : null;
}

let emailId = 0;

/**
 * The address in a batch that makes it fail once: `<name>-<n>-batch-fail-once@…`,
 * in a copy of the issue whose campaign ends with `<name>`. Every send in the
 * run goes to the whole list, and the database keeps the addresses of earlier
 * runs, so the address alone would fail whichever issue reached it first.
 */
function failOnceMarker(batch: unknown[]): string | undefined {
  for (const email of batch as { to?: unknown; tags?: { name: string; value: string }[] }[]) {
    const campaign = email.tags?.find((tag) => tag.name === 'campaign')?.value;
    if (!campaign) continue;
    for (const to of [email.to].flat()) {
      const name = typeof to === 'string' ? /^(.+)-\d+-batch-fail-once@/.exec(to)?.[1] : undefined;
      if (name && campaign.endsWith(name)) return to as string;
    }
  }
  return undefined;
}
/** A received email's attachment as a spec gives it: Resend's metadata, and the bytes in base64. */
type ReceivedFile = { id: string; content: string; [key: string]: unknown };
/** Emails received at the app's inbound address, by id: a spec puts one here before its webhook. */
const received = new Map<
  string,
  { raw: string; email: Record<string, unknown>; files: ReceivedFile[] }
>();
/** `batch-fail-once` addresses whose batch has already failed once (see failOnceMarker). */
const failedOnce = new Set<string>();
/**
 * Batches Resend took, by Idempotency-Key, as Resend keeps them: the same key
 * with the same body gets the first answer again and nothing is sent; the same
 * key with another body is a 409.
 */
const batchesByKey = new Map<string, { body: string; json: unknown }>();

await runMockServer({
  port: MOCK_PORT,
  entry: fileURLToPath(import.meta.url),
  log: Boolean(process.env.MOCK_LOG),
  routes: [
    // -- Momence -------------------------------------------------------------
    {
      path: '/momence/api/v1/Events',
      handler: ({ query }: MockRequest) =>
        query.get('hostId') === MOMENCE.hostId && query.get('token') === MOMENCE.token
          ? { json: momenceEvents() }
          : { status: 401, json: { message: 'Invalid hostId or token' } },
    },
    { method: 'POST', path: '/momence/api/v2/auth/token', handler: issueToken },
    // Members, sessions, bookings and tags that specs added (e2e/momence.ts).
    ...momenceWorld(),
    // -- Mailchimp -----------------------------------------------------------
    ...mailchimpRoutes(),
    // -- Stripe --------------------------------------------------------------
    ...stripeRoutes(),
    // -- pyre-agents (Eve) ---------------------------------------------------
    ...eveRoutes(),
    // -- The landing site (PUBLIC_SITE_URL) ---------------------------------
    { path: '/site/api/events', handler: () => ({ json: [] }) },
    { path: '/site/api/blog-posts.json', handler: () => ({ json: { posts: [] } }) },
    // -- Resend --------------------------------------------------------------
    {
      method: 'POST',
      path: '/resend/emails',
      handler: ({ headers, body }) =>
        resendProblem(headers, body) ?? { json: { id: `e2e-email-${++emailId}` } },
    },
    {
      method: 'POST',
      path: '/resend/emails/batch',
      handler: ({ headers, body }) => {
        if (!Array.isArray(body) || body.length === 0) {
          return { status: 422, json: { name: 'validation_error', message: 'Expected emails' } };
        }
        for (const email of body) {
          const problem = resendProblem(headers, email);
          if (problem) return problem;
        }
        const key = headers['idempotency-key'];
        const taken = typeof key === 'string' ? batchesByKey.get(key) : undefined;
        if (taken) {
          return taken.body === JSON.stringify(body)
            ? { json: taken.json }
            : {
                status: 409,
                json: {
                  name: 'invalid_idempotent_request',
                  message: 'Same idempotency key used with a different request payload.',
                },
              };
        }
        // A batch with a `batch-fail-once` address in it fails outright the
        // first time (a Resend outage mid-send); the same batch then succeeds.
        const marker = failOnceMarker(body);
        if (marker && !failedOnce.has(marker)) {
          failedOnce.add(marker);
          return { status: 500, json: { name: 'application_error', message: 'E2E outage' } };
        }
        const json = { data: body.map(() => ({ id: `e2e-email-${++emailId}` })) };
        if (typeof key === 'string') batchesByKey.set(key, { body: JSON.stringify(body), json });
        return { json };
      },
    },
    // An email it still has: ids a spec seeds as `e2e-kept-…`. Any other is past
    // the 30 days Resend keeps them.
    {
      path: /^\/resend\/emails\/[^/]+$/,
      handler: ({ headers, path }) => {
        if (headers.authorization !== `Bearer ${RESEND_KEY}`) return missingKey;
        const id = path.split('/').pop() ?? '';
        return id.startsWith('e2e-kept-')
          ? {
              json: {
                object: 'email',
                id,
                subject: `Kept ${id}`,
                html: `<p>As it was sent, ${id}</p><a href="https://pyre.test/unsubscribe">Unsubscribe</a>`,
                text: null,
              },
            }
          : { status: 404, json: { name: 'not_found', message: 'Email not found' } };
      },
    },
    // Received email: what a spec put here, and its raw copy, whose URL is
    // signed in production and so asks for no key.
    {
      method: 'POST',
      path: '/resend/__received',
      handler: ({ body }) => {
        const { id, raw, email, files } = body as {
          id: string;
          raw: string;
          email: Record<string, unknown>;
          files?: ReceivedFile[];
        };
        received.set(id, { raw, email, files: files ?? [] });
        return { json: { ok: true } };
      },
    },
    {
      path: /^\/resend\/emails\/receiving\/[^/]+$/,
      handler: ({ headers, path }) => {
        if (headers.authorization !== `Bearer ${RESEND_KEY}`) return missingKey;
        const id = path.split('/').pop() ?? '';
        const found = received.get(id);
        return found
          ? {
              json: {
                object: 'email',
                id,
                headers: {},
                attachments: found.files.map(({ content: _, ...file }) => file),
                ...found.email,
                raw: { download_url: `http://localhost:${MOCK_PORT}/resend/__raw/${id}` },
              },
            }
          : { status: 404, json: { name: 'not_found', message: 'Email not found' } };
      },
    },
    {
      path: /^\/resend\/emails\/receiving\/[^/]+\/attachments$/,
      handler: ({ headers, path }) => {
        if (headers.authorization !== `Bearer ${RESEND_KEY}`) return missingKey;
        const id = path.split('/').at(-2) ?? '';
        const data = (received.get(id)?.files ?? []).map(({ content: _, ...file }) => ({
          ...file,
          download_url: `http://localhost:${MOCK_PORT}/resend/__file/${id}/${file.id}`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        }));
        return { json: { object: 'list', has_more: false, data } };
      },
    },
    {
      path: /^\/resend\/__file\/[^/]+\/[^/]+$/,
      handler: ({ path }) => {
        const [id, fileId] = path.split('/').slice(-2);
        const file = received.get(id)?.files.find((f) => f.id === fileId);
        return file ? { bytes: Buffer.from(file.content, 'base64') } : { status: 404, json: {} };
      },
    },
    {
      path: /^\/resend\/__raw\/[^/]+$/,
      handler: ({ path }) => {
        const found = received.get(path.split('/').pop() ?? '');
        return found ? { text: found.raw } : { status: 404, json: {} };
      },
    },
    // The suppression path marks contacts created before the mailing list
    // moved to Supabase as unsubscribed.
    {
      method: 'PATCH',
      path: /^\/resend\/contacts\/[^/]+$/,
      handler: ({ headers, path }) =>
        headers.authorization === `Bearer ${RESEND_KEY}`
          ? { json: { object: 'contact', id: `e2e-contact-${path.split('/').pop()}` } }
          : missingKey,
    },
  ],
});
