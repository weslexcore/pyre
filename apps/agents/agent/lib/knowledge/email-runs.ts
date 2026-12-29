// When a turn an email started ends (a staff member emailed the agent's own
// address), tell the integrations app, which emails that turn's answer back
// to them in the same thread. An email thread has one conversation, so a
// session takes a turn per email, each carrying its own run id; a turn
// someone asks in it from the Pyre Agent page carries none and is not
// reported.
//
// Best-effort: a report that can't be delivered is logged, and the
// integrations tick settles the run from the audit log once it is stale.

import { postAgentApi } from "../api";

export async function reportEmailRunEnded(
	runId: string,
	sessionId: string,
	turnId: string,
	error?: string,
): Promise<void> {
	if (process.env.AGENT_FORCE_DRY_RUN === "1") return;
	try {
		const { status, body } = await postAgentApi("/api/agent/email-runs", {
			runId,
			sessionId,
			turnId,
			...(error ? { error: error.slice(0, 900) } : {}),
		});
		if (status >= 400) {
			console.error(
				`[email-runs] could not report the end of email run ${runId} (HTTP ${status}): ${String(body.error ?? "")}`,
			);
		}
	} catch (e) {
		console.error(
			`[email-runs] could not report the end of email run ${runId}:`,
			e,
		);
	}
}
