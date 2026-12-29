# AGENTS.md — apps/agents/

A Vercel Eve app, package name `pyre-agents` (not `@pyre/agents`). One deployment, three roles (`scheduler`, `knowledge`, `suggester`; see `agent/lib/role.ts`) chosen per session by the `x-pyre-agent` header. Sessions are started by the integrations app; there is no cron here.

## Toolchain

Node 24 (`engines` in `package.json`), not the repo's Node 22.

## Commands

`yarn workspace pyre-agents <script>`:

- `dev`, `build:eve`
- `test` — Vitest, `tests/`
- `eval` — `evals/`; set `AGENT_FORCE_DRY_RUN=1` so evals write nothing

There is no lint or type-check script and no CI for this app, so run `test` yourself.

## Layout

- `agent/agent.ts` — the agent definition
- `agent/instructions/` — per-role instructions
- `agent/tools/` — tools
- `agent/lib/` — `db.ts`, `api.ts`, `role.ts`, and one folder per role (`knowledge`, `scheduler`, `suggester`)
- `evals/`, `tests/`

## Boundaries

- Reads Supabase directly (`agent/lib/db.ts`); writes only through the integrations app's `/api/agent/*` routes (`agent/lib/api.ts`).
- Never give it Momence or Stripe credentials or let it write the schedule directly.
- Eve's built-in tools stay off (`defaultTools: false`). The web is reached only through the knowledge role's `search_web` and `read_web_page` (`agent/lib/knowledge/web.ts`); keep its link rule (only links from the person, a search, or a page already read) and never add a static `agent/tools/web_*.ts`, which every role would get.
- Never return emails, phone numbers or tokens, and never email anyone outside the staff roster.

## Env and more

`.env.example`; details in `README.md`.
