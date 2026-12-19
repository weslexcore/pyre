// When a turn ends in a session a task comment opened (someone named the
// agent in a comment on a card), tell the integrations app, which posts the
// answer on the task as a comment from the agent. Sent after every turn of
// such a session — the person may carry on in it from the Pyre Agent page —
// and ignored there once the mention is closed, so only the first turn's
// answer becomes a comment.
//
// Best-effort: a report that can't be delivered is logged, and the
// integrations tick settles the mention from the audit log once it is stale.

import { postAgentApi } from '../api';

export async function reportCardMentionEnded(
  runId: string,
  sessionId: string,
  error?: string
): Promise<void> {
  if (process.env.AGENT_FORCE_DRY_RUN === '1') return;
  try {
    const { status, body } = await postAgentApi('/api/agent/card-mentions', {
      runId,
      sessionId,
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
