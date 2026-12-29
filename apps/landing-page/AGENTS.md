# AGENTS.md — apps/landing-page/

Public marketing site plus member and partner pages. Astro 7 with `output: 'server'` on the Vercel adapter (use `export const prerender = true` for static pages), Tailwind v4 through `@tailwindcss/vite`, React 19 islands only where a part is interactive (zero JS by default otherwise), sharp for images, Biome for lint and format. No DaisyUI, ESLint or Prettier.

## Commands

`yarn workspace @pyre/landing-page <script>`:

- `dev`, `build`, `preview`
- `check`, `check:fix`, `lint`, `format`, `type-check`
- `test` (Vitest), `test:e2e`, `test:e2e:ui`
- `optimize:images`, `optimize:videos`

## Layout

- `src/pages` — routes; `src/pages/api` — form and API handlers
- `src/components`, `src/layouts`, `src/content`
- `src/lib` — copy and config (see below)
- `src/assets` — `fonts`, `images`, `logos`, `symbols`, `backgrounds`, imported as modules
- `src/styles/global.css` — Tailwind setup and brand tokens
- `public/` — favicons, videos and SVGs served as-is
- `e2e/` — Playwright suite

## Copy lives in `src/lib`

- All copy and labels live in `src/lib/<section>.ts`, never hardcoded in components.
- Shared types go in `src/lib/types.ts`. Include `alt` / `ariaLabel` text in the config.
- A new section gets its own file and a `<Section>Content` interface.

## Styling and brand

- Tailwind classes before custom CSS.
- `src/styles/global.css` is the source of truth for colour and font tokens; read it rather than trusting any list.
- No more than two brand colours on one surface.
- Fonts: headings `--font-sans` (PP Neue Montreal, usually through `.font-primary-semibold`), body `--font-mono` (PP Neue Montreal Mono), labels and numbers `--font-mono-bold` (PP Fraktion Mono). `--font-logo` (Eckmannpsych) is for the PYRE wordmark only.
- Logos come in `creme`, `gray` and `red` sets under `src/assets/logos/`. The symbols in `src/assets/symbols/` are imported as modules and shown large.
- Always give images alt text and keep visible focus rings.

## Env

See `.env.example`. The base path is `PUBLIC_ASTRO_BASE` (default `/`); the site URL comes from Vercel's own variables.

## Testing

- Unit: `yarn workspace @pyre/landing-page test`.
- E2E: `yarn test:e2e:landing`. First run: `yarn workspace @pyre/landing-page playwright install chromium webkit`.
- Most customers are on phones, so every test runs on three projects: `chromium` (desktop), `mobile-chrome` (Pixel 7) and `mobile-safari` (iPhone 15, WebKit). Run one with `--project=mobile-safari`. Tag phone-only tests with `MOBILE_ONLY_TAG` and desktop-only ones with `DESKTOP_ONLY_TAG`; branch on `isMobile` where layouts differ. The smoke spec fails any page that scrolls sideways.
- The suite serves the production build (`E2E_DEV=1`: `astro dev`) on port 4329 and a mock upstream server on 4330 (`e2e/mock-server/`). Momence, Turnstile's siteverify and the integrations service point at the mock; all other credentials are blanked in `e2e/env.ts`, so tests never reach real services. `e2e/test.ts` fakes the Turnstile widget on every page.
- Specs import `test` / `expect` from `e2e/test.ts`. Test the app's own form handlers through the real route, and assert on the mock's request log with `upstreamRequests()`.
- Any browser `console.error` or page error fails a test; allow expected ones with `test.use({ consoleAllowlist: allowConsole(...) })`.
- Selectors: roles and accessible names first, then existing `data-*` hooks and ids; add `data-testid` only when neither exists.
- How to write one: `docs/e2e-testing.md`. Shared config, fixtures and how to add a suite: `packages/e2e-utils/README.md`.
