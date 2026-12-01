// The contract every Pyre Agent read module in this folder follows. Each
// module owns one area of the dashboard (checklist runs, guests, lost &
// found, …) and exports one AgentRead per op: who may call it (the same
// grant the dashboard page checks), and the read itself, which takes the
// model's input as untrusted JSON and returns a compact, flat shape the
// model reads — filtered by that input so a question pulls in only the
// slice it needs. ./index.ts registers them for /api/agent/pyre.
//
// The person is resolved fresh from their email on every call (getAccess),
// never from the model. Reads never return emails, phone numbers, tokens or
// other people's private data beyond what the dashboard shows the same
// person. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { DashboardAccess } from '@/lib/auth/access';

/** The person in the conversation, as /api/agent/pyre resolved them. */
export interface AgentReader {
  /** Their login email, normalized. Used for "mine" filters and grants — never echoed back. */
  email: string;
  access: DashboardAccess;
}

/** A refusal or bad input: the message the model reads, and the HTTP status. */
export interface ReadError {
  error: string;
  status?: number;
}

export interface AgentRead {
  /** Whether this person may make the read at all (the page's own grant). */
  canRead(access: DashboardAccess): boolean;
  /** What the model is told when canRead says no. */
  noAccess: string;
  read(
    db: SupabaseClient,
    reader: AgentReader,
    input: Record<string, unknown>
  ): Promise<Record<string, unknown> | ReadError>;
}

export function isReadError(value: unknown): value is ReadError {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { error?: unknown }).error === 'string'
  );
}
