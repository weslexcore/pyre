// When a turn a task comment started ends (someone named the agent in a
// comment on a card), tell the integrations app, which posts that turn's
// answer on the task as a comment from the agent. A task has one
// conversation, so a session takes a turn per mention, each carrying its own
// mention id; a turn someone asks in it from the Pyre Agent page carries
// none and is not reported.
//
// Best-effort: a report that can't be delivered is logged, and the
// integrations tick settles the mention from the audit log once it is stale.

import { postAgentApi } from '../api';

export async function reportCardMentionEnded(
  runId: string,
  sessionId: string,
  turnId: string,
  error?: string
): Promise<void> {
  if (process.env.AGENT_FORCE_DRY_RUN === '1') return;
  try {
    const { status, body } = await postAgentApi('/api/agent/card-mentions', {
      runId,
      sessionId,
      turnId,
      ...(error ? { error: error.slice(0, 900) } : {}),
    });
    if (status >= 400) {
      console.error(
        `[card-mentions] could not report the end of mention ${runId} (HTTP ${status}): ${String(body.error ?? '')}`
      );
    }
  } catch (e) {
    console.error(`[card-mentions] could not report the end of mention ${runId}:`, e);
  }
}
