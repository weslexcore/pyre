// Shared Playwright config for the per-app E2E suites.
//
// Every app's playwright.config.ts is a call to `definePyreConfig`, so retries,
// reporters, tracing and the device matrix are decided once, here. An app only
// says which port it serves on and which servers have to be running first.

import { defineConfig, devices, type PlaywrightTestConfig, type Project } from '@playwright/test';

const CI = Boolean(process.env.CI);

/**
 * Where CI's JSON report goes, relative to the app. Inside the output
 * directory, which Playwright empties when a run starts (not when it ends),
 * so it's uploaded with the run's traces and never a stale one.
 */
export const JSON_REPORT_FILE = 'test-results/results.json';

/**
 * Tag a test with this to run it on the phone projects only: behaviour that
 * doesn't exist at desktop widths, like the hamburger menu. Every untagged
 * test runs on all three projects.
 */
export const MOBILE_ONLY_TAG = '@mobile-only';

/**
 * Tag a test with this to run it on the desktop project only. For tests that
 * never open a page (they use the `request` fixture to check a status code,
 * redirect or response body): the device makes no difference to them, so
 * running them three times only adds time.
 */
export const DESKTOP_ONLY_TAG = '@desktop-only';

/**
 * The command that starts an Astro app under test: its production build, on
 * the server bundle Vercel runs (scripts/serve-build.mjs). The dev server
 * compiles a page when it is first asked for and sends it as hundreds of
 * modules, so islands took seconds to hydrate and tests raced them.
 *
 * E2E_DEV=1 runs `astro dev` instead, for writing a spec without a rebuild
 * per change. A spec is only done once it passes on the build. `--ignore-lock`
 * keeps the dev server in the foreground (Astro backgrounds itself when it
 * detects an AI agent) and lets it run beside a developer's own.
 */
export function astroServer(port: number): string {
  if (process.env.E2E_DEV) return `yarn astro dev --ignore-lock --port ${port} --host localhost`;
  return `yarn astro build && node ../../packages/e2e-utils/scripts/serve-build.mjs --port ${port}`;
}

type WebServerEntry = Extract<NonNullable<PlaywrightTestConfig['webServer']>, unknown[]>[number];

export interface PyreConfigOptions {
  /** Port the app under test listens on; `baseURL` is http://localhost:<port>. */
  port: number;
  /**
   * Servers to start before the suite, in order: mock upstreams first, then
   * the app. Shared defaults (reuse locally, piped output, a generous startup
   * timeout) are applied to each.
   */
  webServers: WebServerEntry[];
  /** Directory holding the specs. Defaults to `./e2e`. */
  testDir?: string;
  /** Replaces the default desktop + phone projects (see defaultProjects). */
  projects?: Project[];
  /**
   * A setup project that runs once before every other project, e.g. to seed
   * users and sign them in, saving `storageState` files the specs reuse.
   * Files matching `testMatch` run only in setup, never on the devices.
   */
  setup?: { testMatch: string | RegExp };
  /** Escape hatch for anything else; merged over the shared defaults. */
  overrides?: PlaywrightTestConfig;
}

/**
 * Every test runs on desktop and on two phones, because most customers book
 * from a phone:
 *   - chromium       Desktop Chrome
 *   - mobile-chrome  Pixel 7 (Android Chrome)
 *   - mobile-safari  iPhone 15 on WebKit, the engine every iOS browser uses.
 *                    Chromium's phone emulation doesn't catch Safari-only bugs.
 * `@mobile-only` tests skip the desktop project; `@desktop-only` tests skip
 * both phones.
 */
export function defaultProjects(): Project[] {
  return [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      grepInvert: new RegExp(MOBILE_ONLY_TAG),
    },
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 7'] },
      grepInvert: new RegExp(DESKTOP_ONLY_TAG),
    },
    {
      name: 'mobile-safari',
      use: { ...devices['iPhone 15'] },
      grepInvert: new RegExp(DESKTOP_ONLY_TAG),
    },
  ];
}

function withSetup(projects: Project[], setup: PyreConfigOptions['setup']): Project[] {
  if (!setup) return projects;
  return [
    { name: 'setup', testMatch: setup.testMatch },
    ...projects.map((project) => ({
      ...project,
      dependencies: [...(project.dependencies ?? []), 'setup'],
    })),
  ];
}

export function definePyreConfig(options: PyreConfigOptions): PlaywrightTestConfig {
  const baseURL = `http://localhost:${options.port}`;

  return defineConfig({
    testDir: options.testDir ?? './e2e',
    // A setup file (PyreConfigOptions.setup) is matched by its own project.
    testMatch: '**/*.spec.ts',
    outputDir: process.env.E2E_STRESS ? './test-results/stress' : './test-results',
    fullyParallel: true,
    forbidOnly: CI,
    // The retry is to tell a flaky test from a broken one, and to record its
    // trace. It does not rescue the run: a test that needed it fails the job.
    retries: CI ? 1 : 0,
    failOnFlakyTests: CI,
    // A CI runner has two cores to share with the app and its database.
    workers: CI ? 2 : undefined,
    // CI also writes a JSON report: .github/workflows/e2e.yml reads it to
    // name the flaky tests (see scripts/report-flaky.mjs). A stress run
    // (scripts/stress.mjs) follows the suite's own and leaves its report be.
    reporter: CI
      ? process.env.E2E_STRESS
        ? [['github'], ['line']]
        : [['github'], ['html', { open: 'never' }], ['json', { outputFile: JSON_REPORT_FILE }]]
      : [['list'], ['html', { open: 'never' }]],
    expect: { timeout: 10_000 },
    use: {
      baseURL,
      // CI runners have no GPU, so Chromium draws WebGL in software. The
      // animated hero shader then saturates the CPU and slows every action.
      // The shader (and the site's other animations) stop under reduced motion.
      reducedMotion: 'reduce',
      // Pyre is in Richmond; run the browser there so any date the client
      // formats matches what a local customer sees. A test that checks
      // behaviour for a visitor elsewhere overrides it with test.use.
      timezoneId: 'America/New_York',
      locale: 'en-US',
      // A stress run has no retry to trace, so it keeps each failure's.
      trace: process.env.E2E_STRESS ? 'retain-on-failure' : 'on-first-retry',
      screenshot: 'only-on-failure',
    },
    projects: withSetup(options.projects ?? defaultProjects(), options.setup),
    webServer: options.webServers.map((server) => ({
      reuseExistingServer: !CI,
      // Request logs drown the report; startup errors still surface
      // on stderr. Set E2E_SERVER_LOGS=1 to see everything.
      stdout: process.env.E2E_SERVER_LOGS ? 'pipe' : 'ignore',
      stderr: 'pipe',
      // The app is built first (astroServer).
      timeout: 300_000,
      ...server,
    })),
    ...options.overrides,
  });
}
