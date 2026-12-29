// For a test that changes something there is only one of (a setting, the words
// of one email). Copies of it running side by side, as when CI repeats a
// changed spec, take turns.
//
// The turn is a port held open, so it ends with the worker even if that is
// killed. Prefer a record of the test's own: this is for when there is none.

import { createServer, type Server } from 'node:net';
import { expect, test } from './test';

/** One port each, beside the e2e Supabase stack's (253xx): all runs share its database. */
const PORTS = {
  pins: 25391,
  preferences: 25392,
  'email words': 25393,
  setting: 25394,
  'api key': 25395,
  // The send job works every issue that is due, whoever's it is. In production
  // a lock in Redis keeps it to one run at a time; the suite has no Redis.
  'newsletter send': 25396,
  'schedule lint': 25397,
};

/** The longest wait for a turn: a few copies of a test, each at it for some seconds. */
const LONGEST_WAIT_MS = 60_000;

/**
 * How long between asks, in ms: 5 s at the first pace, 5 s at the second, then
 * the last. Whoever has waited longest asks most often, so is likeliest to be
 * next, and nobody is passed over again and again.
 */
const ASK_EVERY = [...Array<number>(25).fill(200), ...Array<number>(100).fill(50), 5];

const hold = (port: number) =>
  new Promise<Server | null>((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve(null) : reject(error)
    );
    server.listen(port, '127.0.0.1', () => resolve(server));
  });

/**
 * Wait for this test's turn at `thing`, and hold it until the function this
 * returns is called. Time spent queueing doesn't count against the test.
 */
export async function holdTurn(thing: keyof typeof PORTS): Promise<() => Promise<void>> {
  const info = test.info();
  const allowed = info.timeout;
  const asked = Date.now();
  info.setTimeout(allowed + LONGEST_WAIT_MS);
  let turn: Server | null = null;
  await expect
    .poll(
      async () => {
        turn = await hold(PORTS[thing]);
        return turn !== null;
      },
      { message: `a turn at the ${thing}`, intervals: ASK_EVERY, timeout: LONGEST_WAIT_MS }
    )
    .toBe(true);
  info.setTimeout(allowed + Date.now() - asked);
  return () => new Promise<void>((resolve) => (turn as unknown as Server).close(() => resolve()));
}

/** Wait for this test's turn at `thing`, do `work`, and let the next one go. */
export async function takeTurn(thing: keyof typeof PORTS, work: () => Promise<void>) {
  const release = await holdTurn(thing);
  try {
    await work();
  } finally {
    await release();
  }
}
