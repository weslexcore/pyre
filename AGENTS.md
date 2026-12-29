# AGENTS.md

Turborepo monorepo on Yarn 4 workspaces (`apps/*`, `packages/*`) for the Pyre sauna business.
Before working in a workspace, read its guide from the table.

| Path | Package | What it is | Guide |
| --- | --- | --- | --- |
| `apps/landing-page` | `@pyre/landing-page` | Public marketing site, member and partner pages (Astro SSR on Vercel) | `apps/landing-page/AGENTS.md` |
| `apps/integrations` | `@pyre/integrations` | Staff admin dashboard, Momence webhooks, email journeys, hourly cron (Astro SSR on Vercel) | `apps/integrations/AGENTS.md` |
| `apps/agents` | `pyre-agents` | Vercel Eve agent app: scheduler, knowledge and suggester roles | `apps/agents/AGENTS.md` |
| `apps/social` | `@pyre/social` | Authoring tool for Instagram posts and print pieces | `apps/social/AGENTS.md` |
| `apps/supabase` | `@pyre/supabase` | Database migrations, auth config, magic-link email template | `apps/supabase/AGENTS.md` |
| `packages/e2e-utils` | `@pyre/e2e-utils` | Shared Playwright config, fixtures, mock server, e2e Supabase stack | `packages/e2e-utils/README.md` |
| `packages/design-system` | `@pyre/design-system` | React component library (build before use; consumers import its build output) | `.design-sync/conventions.md` |
| `packages/jev` | `@pyre/jev` | Typed questions to the Jev evaluation model through AI Gateway | `packages/jev/README.md` |
| `packages/signals-core` | `@pyre/signals-core` | Signal vocabulary for classifying staff text. Never reuse a retired signal key | `packages/signals-core/README.md` |
| `packages/schedule-core` | `@pyre/schedule-core` | Pure staff-scheduling logic shared by integrations and agents. Its constants and duty keys mirror migration check constraints: change both together | (none) |
| `packages/webhook-core` | `@pyre/webhook-core` | Webhook tracing shared by integrations (writer) and landing-page (reader). `packages/webhook-core/src/execution-store.ts` is the Redis key contract: do not fork it | (none) |

## Toolchain

- Node 22 and Yarn 4, pinned in the root `mise.toml` ([mise](https://mise.jdx.dev)). Run `mise install` once, then `yarn install --immutable`. `apps/agents` alone needs Node 24 (`mise exec node@24 -- ...`).
- With mise activated in your shell the pinned versions apply inside the repo; in a shell without it (scripts, agents), prefix commands with `mise exec --`.
- If `mise` is not installed at all (some agent sandboxes ship only a system Node), `mise exec --` fails and plain commands run on that Node. Install mise (https://mise.jdx.dev/installing-mise.html) and run `mise install`, or at least check that `node -v` reports v22 before building or testing, and say so in your report if it does not.
- The Yarn version is pinned in three places: `mise.toml`, `package.json#packageManager` and `.yarnrc.yml`'s `yarnPath` (which decides the Yarn that runs). Bump all three together.
- Yarn only: never npm or pnpm.

## Root commands

- `yarn dev`, `yarn build`
- `yarn check` / `yarn check:fix` (Biome lint and format), `yarn lint`, `yarn lint:fix`, `yarn format`
- `yarn type-check`
- `yarn test` (unit and property tests)
- `yarn test:e2e`, `yarn test:e2e:landing`, `yarn test:e2e:integrations`, `yarn e2e:check` (rules for e2e specs)
- One workspace: `yarn workspace <package> <script>`.

## Tests

Read `docs/e2e-testing.md` when you:

- add or change behaviour and are deciding what to test: it says which kind of test to write (unit, property or e2e) and when none is needed
- add an endpoint that saves something: CI fails if no e2e test uses it and it isn't on the exceptions list
- add, change or review an e2e spec: the rules that keep it from flaking, and what to run before merging
- see an e2e test flake: a flaky test fails CI, and a retry, a skip or a longer wait is not the fix

How the suites work (fixtures, mock servers, the test database): `packages/e2e-utils/README.md`.

## Git

- Commit your work to your worktree branch when a task is done.
- Do NOT add AI/assistant attribution to git artifacts. Never include a
  `Co-Authored-By: Claude …` (or any Anthropic/AI) trailer in commit messages, and never
  add a "🤖 Generated with Claude Code" footer (or any "Claude"/"Anthropic" mention) to
  commit messages or PR titles/descriptions. Write them as a normal human-authored change.

## Conventions

- Follow the patterns of the workspace you are in.
- TypeScript strict everywhere. Tailwind classes before custom CSS.
- Semantic HTML, accessible names, mobile-first layouts.
- Biome formats and lints (no ESLint, no Prettier).
