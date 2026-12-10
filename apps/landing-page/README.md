## Pyre Marketing Site (Astro + Tailwind v4)

Public marketing/landing site for Pyre. Communicates brand, story, and offerings with fast performance and simple content structure.

### Tech stack / architecture actually used

- **Framework**: Astro `^5`.
- **Styling**: Tailwind CSS `^4` via `@tailwindcss/vite` (no DaisyUI). A guard runs during build: `yarn run check:no-daisyui`.
- **UI**: Astro components with optional React islands via `@astrojs/react`.
- **Languages/Types**: TypeScript (see `src/env.d.ts`).
- **Package manager**: Yarn 4, pinned in `mise.toml` and `package.json#packageManager`.
- **Tooling**: Prettier with `prettier-plugin-astro` and `prettier-plugin-tailwindcss`.
- **Images**: Sharp image service configured in `astro.config.mjs`.
- **Pages/Layout**: `src/pages/index.astro` and `src/layouts/main.astro`.
- **Assets**: webfonts in `public/fonts`, images in `public/images`, logos in `public/logos`.

### Content configuration and styling location

- **Copy/config** is centralized in `src/lib/*.ts` per internal rule "012-copy-configs".
- **Styling** lives in `src/styles/global.css` with a Tailwind-first approach.

### Commands and documentation pointers

- **Authoring workflow commands** (`docs/commands/`):
  - [`docs/commands/create_brief.md`](docs/commands/create_brief.md)
  - [`docs/commands/plan_feature.md`](docs/commands/plan_feature.md)
  - [`docs/commands/create_bugfix_brief.md`](docs/commands/create_bugfix_brief.md)
  - [`docs/commands/plan_bugfix.md`](docs/commands/plan_bugfix.md)
  - [`docs/commands/code_review.md`](docs/commands/code_review.md)
  - [`docs/commands/bugfix_review.md`](docs/commands/bugfix_review.md)
- **Feature plans and reviews**: [`docs/features/`](docs/features/) (e.g., `0001_PLAN.md`, `0004_REVIEW.md`, ...)
- **Briefs archive**: [`docs/briefs/`](docs/briefs/)
- **Internal rules to reference**: `012-copy-configs`, `tailwind_first`, `design_system`, `component_usage`, `mise-node-setup`, `package_manager`.

### Development and scripts

- **Node setup**: Use [mise](https://mise.jdx.dev); the root `mise.toml` pins Node 22 LTS and Yarn 4 (aligns with internal `mise-node-setup`).
- **Install**: `yarn install --immutable`
- **Scripts**:
  - `yarn dev` — start dev server
  - `yarn build` — production build (runs prebuild guard for DaisyUI)
  - `yarn preview` — preview production build
  - `yarn format` — run Prettier across the repo
  - `yarn optimize:videos` — optimize videos under `public/videos/` and emit a manifest

#### Background video optimization

- Requires `ffmpeg` and `ffprobe` installed and available on PATH.
- Can be run via `yarn optimize:videos`.
- Outputs optimized variants to `public/videos/*.{webm,mp4}` and a manifest at `public/videos/videos.manifest.json`.
- If tools are missing locally, set `VIDEO_OPT_STRICT=1` to make the script fail the build; otherwise it will skip with a warning.

### API and deployment notes
- **GitHub Pages-friendly config**: `astro.config.mjs` uses environment variables `ASTRO_SITE` and `ASTRO_BASE` (defaults to `base: "/pyre"`). See also the auto-deploy plan: [`docs/features/0018_GITHUB_PAGES_AUTO_DEPLOY_PLAN.md`](docs/features/0018_GITHUB_PAGES_AUTO_DEPLOY_PLAN.md).

### Getting started

```bash
# 1) Install Node 22 LTS and Yarn 4 (pinned in mise.toml)
mise install
# Activate mise in your shell once, so `node` and `yarn` resolve to the pinned
# versions inside the repo (https://mise.jdx.dev/getting-started.html), e.g.:
#   echo 'eval "$(mise activate bash)"' >> ~/.bashrc   # or zsh/fish
# Without activation, prefix each command below with `mise exec --`.

# 2) Install dependencies (Yarn 4)
yarn install --immutable

# 3) Develop, build, preview
yarn dev
yarn build
yarn preview

# 4) Format code
yarn format
```
