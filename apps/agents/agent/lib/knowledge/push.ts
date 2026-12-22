// Pyre Agent's send_push: a heads-up to the person in the conversation (or
// the owner of the routine, or whoever gave it the task) — a row in their
// inbox as a Pyre Agent alert and a push notification on every device they
// turned push on for. Goes through the integrations app's /api/agent/pyre
// (op 'push') as that person, so it can only ever reach them: the model
// names no recipient. Their own notification switches decide whether it
// lands in the inbox and whether it is pushed, and the result says which.
// That side also dedupes a replayed call and caps how many alerts a session
// (and a person, per hour) may get.

import type { KnowledgeScope } from '../role';
import { callPyre } from './boards';
import { dashboardPath } from './pages';

export interface SendPushInput {
  title: string;
  body?: string;
  url?: string;
}

export async function sendPush(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: SendPushInput
): Promise<Record<string, unknown>> {
  if (!sessionId) return { error: 'This session has no id; an alert cannot be sent from it.' };
  if (process.env.AGENT_FORCE_DRY_RUN === '1') {
    return { dryRun: true, title: input.title, note: 'Dry run: nothing was sent.' };
  }
  return callPyre(scope, sessionId, 'push', {
    title: input.title,
    ...(input.body ? { body: input.body } : {}),
    // A full link on the dashboard's own site is cut to its path; anything
    // else goes as given and is refused there with a reason.
    ...(input.url ? { url: dashboardPath(input.url) ?? input.url } : {}),
  });
}
