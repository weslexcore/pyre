// Pyre Agent's send_email: an internal email written for the person in the
// conversation (or the owner of the routine that opened it) — a shift-note
// digest, a re-order list, a heads-up to the team. Goes through the
// integrations app's /api/agent/pyre (op 'email') as the person, which
// resolves every recipient against the active staff roster and refuses the
// whole email if any is not on it, so nothing reaches outside the team. That
// side also dedupes a replayed call (one email per session and content) and
// caps how many emails a session may send. `plain` sends the body alone as a
// plain-text email, with no branded template around it.
//
// The routine run id comes from the session's auth (lib/role routineRunOf),
// never from the model, so an email is only ever labelled with the routine
// that actually opened the session.

import type { KnowledgeScope } from '../role';
import { callPyre } from './boards';

export interface SendEmailInput {
  to: string[];
  subject: string;
  bodyMd: string;
  /** Plain text with no branded template: the body goes out as written. */
  plain?: boolean;
  /** Give the recipients the conversation too, not only the email. */
  shareChat?: boolean;
}

export async function sendEmail(
  scope: KnowledgeScope,
  sessionId: string | null,
  routineRunId: string | null,
  input: SendEmailInput
): Promise<Record<string, unknown>> {
  if (!sessionId) return { error: 'This session has no id; an email cannot be sent from it.' };
  if (process.env.AGENT_FORCE_DRY_RUN === '1') {
    return {
      dryRun: true,
      subject: input.subject,
      wouldSendTo: input.to,
      ...(input.plain ? { plain: true } : {}),
      ...(input.shareChat ? { shareChat: true } : {}),
      note: 'Dry run: nothing was sent.',
    };
  }
  return callPyre(scope, sessionId, 'email', {
    to: input.to,
    subject: input.subject,
    bodyMd: input.bodyMd,
    ...(input.plain ? { plain: true } : {}),
    ...(input.shareChat ? { shareChat: true } : {}),
    ...(routineRunId ? { routineRunId } : {}),
  });
}
