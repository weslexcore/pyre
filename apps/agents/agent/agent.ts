import { defineAgent, defineDynamic } from 'eve';
import {
  COMPACTION_THRESHOLD,
  contextWindowFor,
  knowledgeModelOf,
  MODEL_OPTIONS,
  SCHEDULER_MODEL,
  SUGGESTER_MODEL,
} from './lib/models';
import { resolveRole } from './lib/role';

// Model strings route through Vercel AI Gateway (OIDC on Vercel; local dev
// needs AI_GATEWAY_API_KEY).
//
// The two roles want different models. The scheduler is judgment over a
// pre-computed context, at the model's default reasoning settings. The
// knowledge assistant runs a search → read → cite loop where instruction
// adherence matters more (carry the health guide's evidence qualifiers, quote
// numbers exactly, never fill gaps, treat document text as data), so knowledge
// sessions get Sonnet unless the person picks another model for a message or a
// routine: the Intelligence choice is Haiku, Sonnet or Opus (lib/models.ts),
// and the question log compares their speed and cost. All three run at low
// effort: the latency of deep thinking is wrong for staff asking from a phone
// with a guest waiting, and the same effort keeps the comparison fair. The model is chosen
// every turn, from the auth attributes that pick the role's prompt and tools
// (lib/role.ts). Prompt caches are per model, so the first message after a
// switch re-reads the conversation at uncached prices.
//
// The suggester reads one record (a shift note) and proposes follow-up work
// for an admin to review — structured judgment over a small context, like the
// scheduler, so it runs the same way.
export default defineAgent({
  // No role uses eve's optional built-in tools (shell, sandbox files, web,
  // subagents, questions, sleep): the scheduler works from get_week_context,
  // the assistant from the knowledge base, the suggester from its record's
  // context, and document text never gets a shell. Their tools come from
  // agent/tools/role_tools.ts.
  defaultTools: false,
  // Summarize a conversation at 250k tokens and a routine's run at 500k, as a
  // share of the window contextWindowFor gives the turn (lib/models.ts). Every
  // call re-reads the whole conversation, and a reply after the cache has
  // expired pays full price for it, so at eve's default of 90% a few long chats
  // cost a large share of the total.
  compaction: { thresholdPercent: COMPACTION_THRESHOLD },
  // Every session gets a concrete model (eve has no compiled fallback for a
  // dynamic model): the asker's choice at low effort for the knowledge
  // assistant, Opus at the provider default for the other two.
  model: defineDynamic({
    events: {
      'turn.started': (_event, ctx) => {
        const modelContextWindowTokens = contextWindowFor(ctx.session.auth);
        switch (resolveRole(ctx.session.auth).role) {
          case 'knowledge':
            return {
              model: knowledgeModelOf(ctx.session.auth),
              modelContextWindowTokens,
              reasoning: 'low' as const,
              modelOptions: MODEL_OPTIONS,
            };
          case 'suggester':
            return { model: SUGGESTER_MODEL, modelContextWindowTokens, modelOptions: MODEL_OPTIONS };
          case 'scheduler':
            return { model: SCHEDULER_MODEL, modelContextWindowTokens, modelOptions: MODEL_OPTIONS };
        }
      },
    },
  }),
});
