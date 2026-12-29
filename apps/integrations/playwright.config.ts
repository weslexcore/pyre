import { fileURLToPath } from 'node:url';
import { astroServer, definePyreConfig, mockVersion } from '@pyre/e2e-utils';
import { APP_ENV, APP_PORT, MOCK_PORT } from './e2e/env';

// Loading e2e/env starts (or reuses) the e2e Supabase stack and migrates it,
// so it has to be up before the app's webServer gets its keys. Needs Docker.
//
// The app runs as its production build (astroServer); E2E_DEV=1 uses `astro dev`.
// auth.setup.ts runs first: it seeds the staff roster and signs each role in.
const MOCK_VERSION = mockVersion(
  fileURLToPath(new URL('./e2e/mock-server/server.ts', import.meta.url))
);

export default definePyreConfig({
  port: APP_PORT,
  overrides: {
    // The run fails if the app called an upstream the mock server has no
    // route for (e2e/global-teardown.ts).
    globalSetup: './e2e/global-setup.ts',
    globalTeardown: './e2e/global-teardown.ts',
    // A side-by-side run (E2E_APP_PORT) keeps its own results; each run
    // clears its output folder, which would otherwise wipe the other run's
    // failures.
    ...(process.env.E2E_APP_PORT && {
      outputDir: `test-results/${APP_PORT}`,
      reporter: [
        ['list'],
        ['html', { open: 'never', outputFolder: `playwright-report/${APP_PORT}` }],
      ],
    }),
  },
  setup: { testMatch: /auth\.setup\.ts/ },
  webServers: [
    {
      name: 'mock upstreams',
      command: 'yarn tsx e2e/mock-server/server.ts',
      url: `http://localhost:${MOCK_PORT}/__health/${MOCK_VERSION}`,
      // The mock Eve app writes the Pyre Agent audit log, as pyre-agents does.
      env: {
        SUPABASE_URL: APP_ENV.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: APP_ENV.SUPABASE_SERVICE_ROLE_KEY,
      },
    },
    {
      name: 'integrations',
      command: astroServer(APP_PORT),
      url: `http://localhost:${APP_PORT}`,
      env: APP_ENV,
    },
  ],
});
