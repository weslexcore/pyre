// Acting as a person without their browser: Pyre Agent applying a change it
// proposed, on its own, for someone who turned auto-approve on
// (lib/pyre-agent/preferences). The change is replayed through the very
// dashboard route a click on Apply would reach, and that route asks
// validateSession who is calling; inside actAs the answer is this person.
//
// Only server code can set it (an AsyncLocalStorage scope, per request, never
// read from anything the caller sends), and only for the length of the call
// it wraps. Everything past the session is unchanged: the route still looks
// up the person's grants in the staff table and refuses what they may not do.
// Server-only.

import { AsyncLocalStorage } from 'node:async_hooks';
import { normalizeEmail } from '@/lib/email/address';
import { listStaff } from './access';
import type { SessionUser } from './types';

const actingAs = new AsyncLocalStorage<SessionUser>();

/** The person this call is being made as, when it is one made by actAs. */
export function currentActor(): SessionUser | null {
  return actingAs.getStore() ?? null;
}

/** The person as a session would describe them, from the staff roster; null when not on it. */
export async function sessionUserFor(email: string): Promise<SessionUser | null> {
  const wanted = normalizeEmail(email);
  if (!wanted) return null;
  const row = ((await listStaff()) ?? []).find((r) => normalizeEmail(r.email ?? '') === wanted);
  if (!row) return null;
  const displayName = row.display_name?.trim() || wanted.split('@')[0];
  const [firstName = '', ...rest] = displayName.split(/\s+/);
  return {
    id: row.user_id ?? '',
    email: wanted,
    displayName,
    firstName,
    lastName: rest.join(' '),
  };
}

/** Run `fn` with every session check inside it answering as `user`. */
export function actAs<T>(user: SessionUser, fn: () => Promise<T>): Promise<T> {
  return actingAs.run(user, fn);
}
