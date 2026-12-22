import { fileURLToPath } from 'node:url';
import { astroServer, definePyreConfig, mockVersion } from '@pyre/e2e-utils';
import { APP_ENV, APP_PORT, MOCK_PORT } from './e2e/env';

// The app runs as its production build (astroServer); E2E_DEV=1 uses `astro dev`.
// The mock server comes up first, so the app's first server-side Momence
// fetch already has somewhere to go.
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
  },
  webServers: [
    {
      name: 'mock upstreams',
      command: 'yarn tsx e2e/mock-server/server.ts',
      url: `http://localhost:${MOCK_PORT}/__health/${MOCK_VERSION}`,
    },
    {
      name: 'landing page',
      command: astroServer(APP_PORT),
      url: `http://localhost:${APP_PORT}`,
      env: APP_ENV,
    },
  ],
});
