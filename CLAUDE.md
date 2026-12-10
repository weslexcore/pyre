# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Architecture

This is a Turborepo monorepo with Yarn workspaces containing multiple applications focused on the Pyre sauna business. The project uses Node.js 22 LTS and Yarn 4.18.0 as the package manager.

### Applications Structure

- **apps/booking-system/**: Next.js 15 booking application with Supabase authentication
- **apps/landing-page/**: Astro 5 marketing website with Tailwind CSS v4
- **apps/supabase/**: Database configuration, migrations, and Supabase CLI tools

### Core Technologies
- **Monorepo**: Turborepo for build orchestration and workspace management
- **Package Manager**: Yarn 4.18.0 (pinned in root `mise.toml`, `package.json#packageManager` and `.yarnrc.yml`'s `yarnPath`, which decides the Yarn that runs; bump all three together)
- **Node.js**: Version 22 LTS (pinned in root `mise.toml`, managed with [mise](https://mise.jdx.dev))
- **TypeScript**: Used across all applications
- **Database**: Supabase (PostgreSQL) with migrations and RLS policies

## Development Commands

### Root-level commands (run from monorepo root):
- `yarn dev` - Start all applications in development mode
- `yarn build` - Build all applications for production
- `yarn lint` - Run linting across all workspaces
- `yarn lint:fix` - Fix linting issues across all workspaces  
- `yarn format` - Format code across all workspaces
- `yarn check` - Run checks across all workspaces
- `yarn check:fix` - Fix checks across all workspaces
- `yarn type-check` - Run TypeScript checking across all workspaces

### Individual workspace commands (alternative syntax):
```bash
# Alternative shorter syntax for specific workspaces:
yarn dev:booking    # Start booking system only
yarn dev:landing    # Start landing page only  
yarn dev:supabase   # Start Supabase only
yarn build:booking  # Build booking system
yarn build:landing  # Build landing page
yarn lint:booking   # Lint booking system
yarn lint:landing   # Lint landing page
yarn format:booking # Format booking system
yarn format:landing # Format landing page
yarn check:booking  # Check booking system
yarn check:landing  # Check landing page
yarn type-check:booking  # TypeScript check booking system
yarn type-check:landing  # TypeScript check landing page
```

### Workspace-specific commands:
```bash
# Booking System (Next.js)
yarn workspace @pyre/booking-system dev
yarn workspace @pyre/booking-system build
yarn workspace @pyre/booking-system lint

# Landing Page (Astro)
yarn workspace @pyre/landing-page dev  
yarn workspace @pyre/landing-page build
yarn workspace @pyre/landing-page format

# Supabase (Database)
yarn workspace @pyre/supabase start
yarn workspace @pyre/supabase stop
yarn workspace @pyre/supabase status
yarn workspace @pyre/supabase reset
yarn workspace @pyre/supabase gen:types
yarn workspace @pyre/supabase migrate
yarn workspace @pyre/supabase new <description>   # new migration, stamped with the current UTC time
yarn workspace @pyre/supabase check:migrations    # new migrations are newer than master's
yarn workspace @pyre/supabase db:diff
yarn workspace @pyre/supabase db:push
yarn workspace @pyre/supabase seed
```

## Booking System Architecture

Next.js 15 application using App Router with Supabase authentication.

### Key Features
- **Next.js 15** with App Router and React 19
- **Supabase** authentication with SSR support (@supabase/ssr)
- **shadcn/ui** components with Tailwind CSS
- **TypeScript** for type safety
- **React Query** (@tanstack/react-query) for data fetching

### Authentication & Database
- Cookie-based sessions with middleware protection
- Three Supabase client configurations:
  - `lib/supabase/client.ts` - Browser client
  - `lib/supabase/server.ts` - Server client (always create new instances)
  - `lib/supabase/middleware.ts` - Middleware client
- Database schema includes locations, offerings, and bookings tables
- Row Level Security (RLS) policies implemented

### Project Structure
```
apps/booking-system/
├── app/                    # Next.js App Router pages
│   ├── auth/              # Authentication pages (login, sign-up, etc.)
│   ├── protected/         # Protected routes requiring authentication
│   ├── admin/             # Admin interface (locations, offerings)
│   ├── schedule/          # Public schedule display
│   ├── account/           # User account management
│   └── unauthorized/      # Access denied page
├── components/            # React components
│   ├── ui/               # shadcn/ui components
│   └── providers/        # Context providers
├── lib/                   # Utilities and configurations
│   └── supabase/         # Supabase client configurations and queries
└── hooks/                 # Custom React hooks
```

## Landing Page Architecture

Astro 5 static site with Tailwind CSS v4 for fast, performance-focused marketing.

### Key Features
- **Astro 5** with component islands architecture
- **Tailwind CSS v4** via @tailwindcss/vite (no DaisyUI)
- **React islands** for interactive components
- **Sharp** for image optimization
- **Biome** for linting and formatting

### Content Management & Development Workflow
- Copy/configuration centralized in `src/lib/*.ts` files (follows "012-copy-configs" rule)
- Assets organized in `public/` (fonts, images, logos, symbols)  
- Styling in `src/styles/global.css` with Tailwind-first approach

### Project Structure
```
apps/landing-page/
├── src/
│   ├── components/        # Astro and React components
│   ├── layouts/          # Astro layouts
│   ├── pages/            # Astro pages and routes
│   ├── lib/              # Content configuration files
│   └── styles/           # Global CSS
├── public/               # Static assets
```

## Database Management

All database operations are managed through the Supabase workspace.

### Migration Guidelines
- All database migrations go into `apps/supabase/migrations/`
- Migration files must follow naming convention: `YYYYMMDDHHmmss_description.sql`, stamped with the **current UTC time**
- **Always create migrations with `yarn workspace @pyre/supabase new <description>`**, which stamps the file with the current UTC time. If a file must be named by hand, take the timestamp from `date -u +%Y%m%d%H%M%S`. Never invent, round (e.g. `120000`), or reuse a timestamp.
- Migrations are applied to production on merge to master (`.github/workflows/supabase-migrations.yml`), and `supabase db push` refuses a migration older than one already applied. If master gains a newer migration before your PR merges, rename yours to the current time (`git mv`).
- Check before pushing: `yarn workspace @pyre/supabase check:migrations` (the same check runs on every PR that touches migrations)
- PRs that touch migrations also run `supabase db push --dry-run` against production (`.github/workflows/migration-dry-run.yml`, read-only role). It fails if production would refuse the push, including when production has migrations the branch lacks (staging shares the production database)
- Always include RLS policies when creating tables
- Use lowercase SQL with comprehensive comments
- Generate TypeScript types: `yarn workspace @pyre/supabase gen:types`

### Key Database Tables
- **locations**: Sauna locations with address and active status
- **offerings**: Services offered at locations with pricing, duration, and slot management (has available_slots)
- **bookings**: User bookings with session details and status (linked to offerings and users)
- **schedule** (VIEW): Public view combining offerings with location information for display

### Session Types and Business Logic
- **Session Types**: Social, Silent, Guided with different pricing and capacity
- **Slot Management**: Real-time availability tracking via available_slots field
- **Location-based Pricing**: Different pricing tiers based on location and session type
- **Admin Detection**: `public.is_admin()` resolves the signed-in user's `staff` row (by `staff.user_id`, else by the JWT email) and returns its `is_admin`; `public.has_page(text)` checks a page grant the same way

### RLS (Row Level Security) Implementation
- **Granular policies** for each table and operation (SELECT, INSERT, UPDATE, DELETE)
- **Admin detection** via `is_admin()`, backed by the `staff` table (dashboard access is managed on /admin/users; staff sign in with Supabase Auth magic links)
- **Public access** to active locations and their offerings
- **User isolation** for bookings (users can only see/modify their own bookings)
- **Schedule view** for public display of offerings with location information

## Development Setup

### Node.js Version Management
- **CRITICAL**: Always use Node.js 22 LTS. The root `mise.toml` pins Node and Yarn
- Run `mise install` once; with mise activated in your shell the pinned versions apply inside the repo
- In a shell without mise activated (scripts, agents), prefix commands with `mise exec --`
- If `mise` is not installed at all (some agent sandboxes ship only a system Node), `mise exec --` fails and plain commands run on that Node. Install mise (https://mise.jdx.dev/installing-mise.html) and run `mise install`, or at least check that `node -v` reports v22 before building or testing, and say so in your report if it does not

### Installation
```bash
# 1. Install the pinned Node and Yarn versions
mise install

# 2. Install dependencies
yarn install --immutable

# 3. Start development
yarn dev
```

### Environment Variables
Booking system requires:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`

Landing page uses:
- `ASTRO_SITE` - Site URL for production (optional)
- `ASTRO_BASE` - Base path for assets (defaults to "/pyre" for GitHub Pages)

## Code Conventions

### General Guidelines
- Follow existing patterns and conventions in each workspace
- Use TypeScript strictly across all applications
- Prefer composition over inheritance
- Write clean, readable code with proper error handling

### Styling Conventions
- **Booking System**: shadcn/ui with CSS variables for theming
- **Landing Page**: Tailwind CSS v4 utility-first approach
- Follow mobile-first responsive design patterns
- Use semantic HTML elements for accessibility

### Component Guidelines
- Create reusable components following existing patterns
- Use proper TypeScript types for all props and functions
- Implement proper error boundaries and loading states
- Follow accessibility best practices

## Important Rules from .cursor/rules

### Package Manager
- Always use `yarn` (not npm) as the package manager
- Use `yarn add` instead of `npm install`

### Database Migrations  
- Store all copy in `src/lib/*.ts` configuration files (landing-page)
- Avoid hardcoding copy in components
- Create granular RLS policies (separate for each operation and role)
- Include comprehensive comments in migration files

### Tech Stack Guidelines
- Use Node.js 22 pinned in `mise.toml`. Use `mise install` (and `mise exec --` where mise is not activated) to get the proper node version.
- Follow Astro's zero-JS by default philosophy for landing page
- Leverage Next.js App Router patterns for booking system
- Create proper TypeScript interfaces and types

### Landing Page Development Workflow
- Follow structured development commands in `apps/landing-page/docs/commands/`
- Create briefs before implementing features using `create_brief.md`
- Plan features and bugfixes using dedicated planning commands
- Store documentation in organized `docs/` structure

## Testing and Quality

### Linting and Formatting
- **Booking System**: ESLint (Next.js) and Biome for linting; Biome available for formatting
- **Landing Page**: Biome for linting and formatting
- Run quality checks: `yarn lint` and `yarn format`

### End-to-End Tests (Playwright)
- Each app owns its suite in `apps/<app>/e2e/`. Shared config, fixtures, stubs and the mock-server helper live in `packages/e2e-utils` (`@pyre/e2e-utils`; see its README for adding a suite)
- Landing page: `yarn test:e2e:landing` (or `yarn workspace @pyre/landing-page test:e2e`, `test:e2e:ui` for the UI mode). First run: `yarn workspace @pyre/landing-page playwright install chromium webkit`
- Most customers are on phones, so every test runs on three projects: `chromium` (desktop), `mobile-chrome` (Pixel 7) and `mobile-safari` (iPhone 15, WebKit). Run one with `--project=mobile-safari`. Tag phone-only behaviour with `MOBILE_ONLY_TAG`; branch on `isMobile` where layouts differ. The smoke spec fails any page that scrolls sideways
- The suite starts `astro dev --ignore-lock` on port 4329 and a mock upstream server on 4330 (`e2e/mock-server/`). Momence v1 (`MOMENCE_API_BASE`), Turnstile's siteverify (`CLOUDFLARE_TURNSTILE_VERIFY_URL`) and the integrations service point at the mock; all other credentials are blanked in `e2e/env.ts`, so tests never reach real services. Turnstile is on: `e2e/test.ts` fakes the widget on every page
- Test the app's own form handlers (`/api/partner-verification`, `/api/referral-redemption`) through the real route, and check the mock's request log with `upstreamRequests()` from `e2e/test.ts`: a handler answers a discarded bot submission with the same success as a real one
- Specs import `test`/`expect` from `e2e/test.ts`. Any browser `console.error` or page error fails a test; allow expected ones with `test.use({ consoleAllowlist: allowConsole(...) })`
- Selectors: roles and accessible names first, then existing `data-*` hooks and ids; add `data-testid` only when neither exists
- Integrations: `yarn test:e2e:integrations` (needs Docker running). It runs against a real local Supabase stack, separate from your dev stack: project `pyre-e2e` on ports 553xx (API 55321, Mailpit 55324), rebuilt from `apps/supabase` (config and migrations) on every run, so new migrations apply automatically. `astro dev` on 4339, mock upstreams (Momence, Resend) on 4340. Under `E2E=1` the app reads no `.env` file at all (`vite.envDir` in astro.config.mjs), so it can never reach production; every variable comes from `apps/integrations/e2e/env.ts`. `e2e/auth.setup.ts` seeds the staff roster (`e2e/roles.ts`) and signs each role in; specs pick one with `test.use({ storageState })`. Start clean with `yarn workspace @pyre/integrations e2e:supabase:reset`; stop it with `e2e:supabase:stop`
- CI: `.github/workflows/e2e.yml` runs a suite on PRs that touch its app or what it depends on (Chromium and WebKit). The report and traces are uploaded after every run, and tests that only passed on a retry are flagged as flaky in the job summary. The `E2E` check is required on master and covers every suite

### Type Checking
- Run TypeScript checks: `yarn type-check`
- Generate database types: `yarn workspace @pyre/supabase gen:types`
- Ensure type safety across all workspaces
- Where possible, use tailwind css classes instead of css to style elements.
- use mise to select the proper node version

## Git & Attribution
- Commit your work to your worktree branch when a task is done.
- Do NOT add AI/assistant attribution to git artifacts. Never include a
  `Co-Authored-By: Claude …` (or any Anthropic/AI) trailer in commit messages, and never
  add a "🤖 Generated with Claude Code" footer (or any "Claude"/"Anthropic" mention) to
  commit messages or PR titles/descriptions. Write them as a normal human-authored change.