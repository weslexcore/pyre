// Inbound auth for the HTTP session API (POST /eve/v1/session): the
// integrations app calls with `Authorization: Bearer ${EVE_CHANNEL_SECRET}`
// — its "Draft schedule" endpoint for the scheduler, its "Ask" endpoint for
// the knowledge assistant. Vercel OIDC covers CLI / internal-deployment
// access; localDev keeps `eve dev` open locally.
//
// Which role a session runs as is decided here too: a request carrying
// `x-pyre-agent: knowledge` (plus the asking staff member's access as JSON in
// `x-pyre-knowledge-scope`) has both stamped onto the session's auth
// attributes, and so does `x-pyre-agent: suggester` with the suggestion run
// and the record it is about (`x-pyre-suggest-run`, `x-pyre-suggest-source`);
// the instructions and tools resolve from them per session (lib/role.ts).
// Anything else is the scheduler. Only an authenticated
// caller reaches this point, so the headers are trusted as far as the
// caller is — and the scope only ever narrows what the knowledge tools read.
//
// The event handlers below keep the knowledge assistant's audit log
// (lib/knowledge/audit.ts): asker and scope at turn start, tool calls as
// they are requested and their results as they land, narration between
// them, the answer, and the outcome. They see the session's auth, which
// hooks do not; the question itself is recorded by
// agent/hooks/knowledge_audit.ts.

import { type AuthFn, extractBearerToken, localDev, vercelOidc } from 'eve/channels/auth';
import { defaultEveAuth, eveChannel } from 'eve/channels/eve';
import {
  auditAnswer,
  auditModel,
  auditOutcome,
  auditThought,
  auditToolCalls,
  auditTrailCalls,
  auditTrailResult,
  auditTurnStarted,
  calledTool,
} from '../lib/knowledge/audit';
import { reportCardMentionEnded } from '../lib/knowledge/card-mentions';
import { reportEmailRunEnded } from '../lib/knowledge/email-runs';
import { reportRoutineEnded } from '../lib/knowledge/routines';
import { knowledgeModelOf } from '../lib/models';
import { reportTurnEnded } from '../lib/suggester/report';
import {
  AGENT_HEADER,
  CARD_MENTION_HEADER,
  cardMentionOf,
  EMAIL_RUN_HEADER,
  emailRunOf,
  INTELLIGENCE_HEADER,
  type KnowledgeScope,
  parseIntelligence,
  parseKnowledgeScope,
  parseSuggestRun,
  parseSuggestSource,
  ROUTINE_RUN_HEADER,
  resolveRole,
  routineRunOf,
  SCOPE_HEADER,
  SUGGEST_RUN_HEADER,
  SUGGEST_SOURCE_HEADER,
} from '../lib/role';

function channelSecretAuth(): AuthFn<Request> {
  return (request) => {
    const secret = process.env.EVE_CHANNEL_SECRET;
    if (!secret) return null;

    const token = extractBearerToken(request.headers.get('authorization'));
    if (!token || token !== secret) return null;

    return {
      authenticator: 'channel-secret',
      principalId: 'pyre-integrations',
      principalType: 'service',
      attributes: {},
    };
  };
}

/** The suggestion run a suggester session saves into, or undefined for other roles. */
function suggestRunOf(ctx: {
  session: { auth: Parameters<typeof resolveRole>[0] };
}): string | null | undefined {
  const { role, suggest } = resolveRole(ctx.session.auth);
  return role === 'suggester' ? (suggest?.runId ?? null) : undefined;
}

/** The knowledge scope of a session, or null for scheduler sessions. */
function knowledgeScopeOf(ctx: { session: { auth: Parameters<typeof resolveRole>[0] } }): KnowledgeScope | null {
  const { role, scope } = resolveRole(ctx.session.auth);
  return role === 'knowledge' ? scope : null;
}

export default eveChannel({
  auth: [channelSecretAuth(), vercelOidc(), localDev()],
  // A follow-up that lands mid-turn waits for the turn to finish instead of
  // steering it (eve's default since 0.33). A refinement or a second question
  // is a new request, not a correction to the answer being written. The Pyre
  // Agent chat's "Send now" overrides this per message with
  // `turnPolicy: "steer"`, and its queue is its own (README, "Turn policy").
  turnPolicy: 'queue',
  onMessage(ctx) {
    const caller = defaultEveAuth(ctx);
    if (!caller) return { auth: caller };

    const agent = ctx.eve.request.headers.get(AGENT_HEADER)?.trim().toLowerCase();
    if (agent === 'suggester') {
      // Normalised through the parsers, so the stored attributes are either
      // well-formed or empty — and an empty source leaves the tools refusing
      // to run rather than guessing.
      const run = parseSuggestRun(ctx.eve.request.headers.get(SUGGEST_RUN_HEADER));
      const source = parseSuggestSource(ctx.eve.request.headers.get(SUGGEST_SOURCE_HEADER));
      return {
        auth: {
          ...caller,
          attributes: {
            ...caller.attributes,
            agent: 'suggester',
            ...(run ? { run } : {}),
            ...(source ? { source: `${source.type}:${source.id}` } : {}),
          },
        },
      };
    }
    if (agent !== 'knowledge') return { auth: caller };

    // Normalise through the parser so the stored attribute is always a
    // well-formed scope, whatever the header carried.
    const scope = parseKnowledgeScope(ctx.eve.request.headers.get(SCOPE_HEADER));
    // A saved routine's run (Pyre Agent routines): reported back on when the
    // turn ends, so its owner is told the answer is ready.
    const routine = parseSuggestRun(ctx.eve.request.headers.get(ROUTINE_RUN_HEADER));
    // A task comment that named the agent: reported back on when the turn
    // ends, so the answer is posted on the task as a comment. Per message:
    // a task's mentions all continue one session, each with its own id.
    const cardMention = parseSuggestRun(ctx.eve.request.headers.get(CARD_MENTION_HEADER));
    // An email to the agent's address: reported back on when the turn ends,
    // so the answer is emailed back. Per message: an email thread's emails
    // all continue one session, each with its own run id.
    const emailRun = parseSuggestRun(ctx.eve.request.headers.get(EMAIL_RUN_HEADER));
    return {
      auth: {
        ...caller,
        attributes: {
          ...caller.attributes,
          agent: 'knowledge',
          scope: JSON.stringify(scope),
          // Which model answers this message (lib/models.ts).
          intelligence: parseIntelligence(ctx.eve.request.headers.get(INTELLIGENCE_HEADER)),
          ...(routine ? { routine } : {}),
          ...(cardMention ? { cardMention } : {}),
          ...(emailRun ? { emailRun } : {}),
        },
      },
    };
  },
  events: {
    async 'turn.started'(data, _channel, ctx) {
      const scope = knowledgeScopeOf(ctx);
      // The scope is the person asking this turn; the row stays in the
      // conversation of whoever opened the session.
      if (scope) {
        await auditTurnStarted(
          ctx.session.id,
          data.turnId,
          scope,
          resolveRole(ctx.session.auth).owner
        );
        await auditModel(ctx.session.id, data.turnId, knowledgeModelOf(ctx.session.auth));
      }
    },
    async 'actions.requested'(data, _channel, ctx) {
      if (!knowledgeScopeOf(ctx)) return;
      const calls = data.actions
        .filter((a) => a.kind === 'tool-call')
        .map((a) => ({
          callId: a.callId,
          ...calledTool(
            (a as { toolName: string }).toolName,
            a.input as Record<string, unknown>
          ),
        }));
      await Promise.all([
        auditToolCalls(
          ctx.session.id,
          data.turnId,
          calls.map(({ tool, input }) => ({ tool, input }))
        ),
        auditTrailCalls(ctx.session.id, data.turnId, calls),
      ]);
    },
    async 'action.result'(data, _channel, ctx) {
      if (!knowledgeScopeOf(ctx)) return;
      if (data.result.kind !== 'tool-result') return;
      const failed =
        data.status === 'failed' || data.status === 'rejected' || data.result.isError === true;
      await auditTrailResult(ctx.session.id, data.turnId, {
        callId: data.result.callId,
        status: failed ? 'failed' : 'completed',
        output: data.result.output,
        ...(failed
          ? {
              error:
                data.error?.message ??
                (data.status === 'rejected' ? 'The call was not allowed' : 'The tool failed'),
            }
          : {}),
      });
    },
    async 'reasoning.completed'(data, _channel, ctx) {
      if (!knowledgeScopeOf(ctx)) return;
      await auditThought(ctx.session.id, data.turnId, data.reasoning);
    },
    async 'message.completed'(data, _channel, ctx) {
      if (!knowledgeScopeOf(ctx)) return;
      if (!data.message) return;
      // Narration before a tool call ends with 'tool-calls' and joins the
      // trail; the answer is the block that ends the step for any other reason.
      if (data.finishReason === 'tool-calls') {
        await auditThought(ctx.session.id, data.turnId, data.message);
      } else {
        await auditAnswer(ctx.session.id, data.turnId, data.message);
      }
    },
    // A suggester turn's end is reported to the integrations app, which
    // fails the run if the agent never saved (lib/suggester/report.ts).
    async 'turn.completed'(data, _channel, ctx) {
      const run = suggestRunOf(ctx);
      if (run !== undefined) {
        await reportTurnEnded(run, ctx.session.id);
        return;
      }
      if (!knowledgeScopeOf(ctx)) return;
      await auditOutcome(ctx.session.id, data.turnId, 'answered');
      const routine = routineRunOf(ctx.session.auth);
      if (routine) await reportRoutineEnded(routine, ctx.session.id);
      const mention = cardMentionOf(ctx.session.auth);
      if (mention) await reportCardMentionEnded(mention, ctx.session.id, data.turnId);
      const email = emailRunOf(ctx.session.auth);
      if (email) await reportEmailRunEnded(email, ctx.session.id, data.turnId);
    },
    async 'turn.failed'(data, _channel, ctx) {
      const run = suggestRunOf(ctx);
      if (run !== undefined) {
        await reportTurnEnded(run, ctx.session.id, `${data.code}: ${data.message}`);
        return;
      }
      if (!knowledgeScopeOf(ctx)) return;
      await auditOutcome(ctx.session.id, data.turnId, 'failed', `${data.code}: ${data.message}`);
      const routine = routineRunOf(ctx.session.auth);
      if (routine) await reportRoutineEnded(routine, ctx.session.id, `${data.code}: ${data.message}`);
      const mention = cardMentionOf(ctx.session.auth);
      if (mention) await reportCardMentionEnded(mention, ctx.session.id, data.turnId, `${data.code}: ${data.message}`);
      const email = emailRunOf(ctx.session.auth);
      if (email) await reportEmailRunEnded(email, ctx.session.id, data.turnId, `${data.code}: ${data.message}`);
    },
    async 'turn.cancelled'(data, _channel, ctx) {
      const run = suggestRunOf(ctx);
      if (run !== undefined) {
        await reportTurnEnded(run, ctx.session.id, 'The agent was cancelled');
        return;
      }
      if (!knowledgeScopeOf(ctx)) return;
      await auditOutcome(ctx.session.id, data.turnId, 'cancelled');
      const routine = routineRunOf(ctx.session.auth);
      if (routine) await reportRoutineEnded(routine, ctx.session.id, 'The run was cancelled');
      const mention = cardMentionOf(ctx.session.auth);
      if (mention) await reportCardMentionEnded(mention, ctx.session.id, data.turnId, 'The reply was cancelled');
      const email = emailRunOf(ctx.session.auth);
      if (email) await reportEmailRunEnded(email, ctx.session.id, data.turnId, 'The answer was cancelled');
    },
  },
});
