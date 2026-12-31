# AGENTS.md — apps/integrations/

Staff admin dashboard (`src/pages/admin`), Momence webhooks, email journeys and newsletters (Resend, React Email), the hourly cron, and the `/api/agent/*` write API used by `apps/agents`. Astro 7 SSR on Vercel, React 19, Tailwind v4, Supabase, Upstash Redis and QStash, PostHog. `README.md` is the detailed reference; this file is the front door.

## Commands

`yarn workspace @pyre/integrations <script>`:

- `dev`, `build`
- `check`, `check:fix`, `type-check`
- `test` — Vitest, colocated `*.test.ts`
- `email` — email template preview on port 3030
- `test:e2e`, `test:e2e:ui`, `e2e:supabase:reset`, `e2e:supabase:stop`

## Rules that must not be broken

- Momence is the source of truth and is never mirrored into Supabase. One exception: the mailing list (`newsletter_subscribers`) keeps names, phone numbers and tags, refreshed from Momence (`src/lib/mailing-list/from-momence.ts`).
- All email goes through `sendTemplate()` in `src/lib/email/send.ts`. Sends are idempotent (`email_sends.send_key`). The suppression check fails closed.
- The words of most registry templates live in the `email_templates` table, edited at `/admin/email-templates/<key>` (`src/lib/email/templates/`). `sendTemplate()` renders the stored words and falls back to the code component when the row is missing or bad. A new prop a template should be able to say needs adding in three places: its `xxxEditable.values` (`src/emails/templates/*.tsx`), its catalog fields, and a new migration if the seeded copy should use it. `seed.test.tsx` checks they agree.
- A Resend or PostHog failure must never make the Momence webhook return 500.
- Real sends are gated by `EMAIL_LIVE_TEMPLATES` and `EMAIL_DEV_WHITELIST`.
- `security.checkOrigin` is off in `astro.config.mjs`, so every cookie-authenticated mutating route must require JSON and call `assertSameOrigin()`. Copy the pattern in `src/pages/api/admin/water-tests.ts`.
- A connected app (`/mcp`, `src/lib/connected-apps/`) only reads and proposes. Never add a tool that applies, sends or deletes, and run every tool through `callTool()`, which records the call first and does not run what it cannot record. `README.md` "Connected apps" has the rest.
- Guard pages and routes with the helpers in `src/lib/auth/admin.ts` (`requireAdmin`, `requirePage`, `requireStaff`, …). Access comes from the `staff` table.
- Keep the immutable cache header for `/email/(.*)` in `vercel.json`, and version email asset URLs instead of replacing files.
- Cron jobs are registered in `src/lib/cron/jobs.ts` and run from `/api/cron/tick` (QStash, `Bearer CRON_SECRET`; `?dryRun=1` and `?job=<name>` for testing).

## Env

`.env.example` and `src/env.d.ts`.

## Testing

- Unit: `yarn workspace @pyre/integrations test`.
- E2E: `yarn test:e2e:integrations` (needs Docker running). It runs against a real local Supabase stack, separate from your dev stack: project `pyre-e2e` on ports 253xx (API 25321, Mailpit 25324), rebuilt from `apps/supabase` (config and migrations) on every run, so new migrations apply automatically.
- The app's production build runs on 4339 (`E2E_DEV=1`: `astro dev`) and mock upstreams (Momence, Resend) on 4340. Under `E2E=1` the app reads no `.env` file at all (`vite.envDir` in `astro.config.mjs`), so it can never reach production; every variable comes from `e2e/env.ts`. An email reaches the mock (`emailsTo` in `e2e/upstream.ts`) only if its template is in `LIVE_TEMPLATES` (`e2e/partners.ts`); any other is held back, as in production.
- `e2e/auth.setup.ts` seeds the staff roster (`e2e/roles.ts`) and signs each role in; specs pick one with `test.use({ storageState })`.
- The run fails if the app called an upstream the mock does not route.
- Start clean with `e2e:supabase:reset`; stop the stack with `e2e:supabase:stop`.
- How to write one: `docs/e2e-testing.md`. Shared config and fixtures: `packages/e2e-utils/README.md`.

## Read more

`README.md` sections "System overview", "The hourly cron", "Email system", "Journeys", "Suppression", "Partner verification" and "Connected apps", plus `docs/event-flows.md`.
