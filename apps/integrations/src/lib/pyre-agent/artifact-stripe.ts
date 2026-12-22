// Stripe as an artifact's data (./artifact-data): the same read query_stripe
// makes in a conversation (./reads/stripe), with two differences.
//
// Who is looking matters. Other sources answer a shared page as its owner and
// stop there. But what a page asks for comes from the viewer's browser, which
// can ask for something else, and behind this source is every payment and the
// name of who made it. So someone who is not an admin gets totals (summary)
// only; single payments, payouts and customers come back to admins alone.
//
// Answers are kept for a few minutes. A page reads again every minute and
// each time it is looked at, and a year's summary is dozens of calls to
// Stripe. `asOf` says when the figures were read. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { DashboardAccess } from '@/lib/auth/access';
import { StripeNotConfiguredError, stripeKeyId } from '@/lib/stripe/client';
import { runAgentRead } from './reads';
import { stripeRead } from './reads/stripe';
import type { AgentReader } from './reads/types';

type Answer = Awaited<ReturnType<typeof runAgentRead>>;

export const STRIPE_KEEP_MS = 5 * 60_000;
/** Enough for every page in use; the oldest goes first. */
const MAX_KEPT = 200;

const kept = new Map<string, { answer: Promise<Answer>; until: number }>();

/** One Stripe read for a page: as `reader` (its owner), for `viewer` to see. */
export async function readStripeForArtifact(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>,
  viewer: DashboardAccess
): Promise<Answer> {
  // Before the cache: a kept answer is no way past the owner's own grant.
  if (!stripeRead.canRead(reader.access)) {
    return { status: 403, body: { error: stripeRead.noAccess } };
  }
  if (input.summary === undefined && !viewer.isAdmin) {
    return {
      status: 403,
      body: {
        error: 'Only admins can see single payments, payouts and customers from Stripe.',
      },
    };
  }

  let account: string;
  try {
    account = await stripeKeyId();
  } catch (error) {
    // No key: the read itself says so.
    if (error instanceof StripeNotConfiguredError) return runAgentRead(db, reader, 'stripe', input);
    throw error;
  }

  const now = Date.now();
  for (const [key, entry] of kept) if (entry.until <= now) kept.delete(key);
  const key = `${account} ${JSON.stringify(input)}`;
  const found = kept.get(key);
  if (found) return found.answer;

  // Kept while it is still being read, so several viewers wait on one read.
  const answer = runAgentRead(db, reader, 'stripe', input).then((result) =>
    result.status === 200
      ? { ...result, body: { ...result.body, asOf: new Date().toISOString() } }
      : result
  );
  kept.set(key, { answer, until: now + STRIPE_KEEP_MS });
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
  // A failed read, or part of a range, is worth trying again at once.
  const drop = () => {
    if (kept.get(key)?.answer === answer) kept.delete(key);
  };
  answer.then((result) => {
    if (result.status !== 200 || result.body.incomplete) drop();
  }, drop);
  return answer;
}

/** For tests. */
export function forgetStripeAnswers(): void {
  kept.clear();
}
