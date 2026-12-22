// For a test that changes something there is only one of (a setting, the words
// of one email). Copies of it running side by side, as when CI repeats a
// changed spec, take turns.
//
// The turn is a port held open, so it ends with the worker even if that is
// killed. Prefer a record of the test's own: this is for when there is none.

import { createServer, type Server } from 'node:net';
import { expect } from './test';

/** One port each, beside the e2e Supabase stack's (253xx): all runs share its database. */
const PORTS = {
  pins: 25391,
  preferences: 25392,
  'email words': 25393,
  setting: 25394,
  'api key': 25395,
};

const hold = (port: number) =>
  new Promise<Server | null>((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve(null) : reject(error)
    );
    server.listen(port, '127.0.0.1', () => resolve(server));
  });

/** Wait for this test's turn at `thing`, do `work`, and let the next one go. */
export async function takeTurn(thing: keyof typeof PORTS, work: () => Promise<void>) {
  let turn: Server | null = null;
  await expect
    .poll(
      async () => {
        turn = await hold(PORTS[thing]);
        return turn !== null;
      },
      { message: `a turn at the ${thing}`, intervals: [50, 100, 200], timeout: 20_000 }
    )
    .toBe(true);
  try {
    await work();
  } finally {
    await new Promise((resolve) => (turn as unknown as Server).close(resolve));
  }
}
