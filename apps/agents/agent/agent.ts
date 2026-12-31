import { defineAgent, defineDynamic } from 'eve';
import { CLAUDE_CONTEXT_TOKENS, claude } from './lib/claude';
import { knowledgeModelOf, MODEL_OPTIONS, SCHEDULER_MODEL, SUGGESTER_MODEL } from './lib/models';
import { resolveRole } from './lib/role';

// Every role runs on Claude, called directly at Anthropic with
// ANTHROPIC_API_KEY (lib/claude.ts): when the account is out of credit the turn
// fails with Anthropic's reason instead of moving to Vercel's paid models.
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
// with a guest waiting, and the same effort keeps the comparison fair. The model
// is chosen from the auth attributes that pick the role's prompt and tools
// (lib/role.ts), which stay the same for a whole turn. Prompt caches are per
// model, so the first message after a switch re-reads the conversation at
// uncached prices.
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
  // Summarize a conversation at a quarter of the window (250k tokens on the 1M
  // models; the prompt and tools alone are about 100k). Every call re-reads the
  // whole conversation, and a reply after the cache has expired pays full price
  // for it, so at eve's default of 90% a few long chats cost a large share of
  // the total.
  compaction: { thresholdPercent: 0.25 },
  // Every session gets a concrete model (eve has no compiled fallback for a
  // dynamic model): the asker's choice at low effort for the knowledge
  // assistant, Opus at the provider default for the other two.
  // Chosen at every step because eve takes a provider's own model object only
  // there; for a whole turn it accepts nothing but a gateway model name.
  model: defineDynamic({
    events: {
      'step.started': (_event, ctx) => {
        switch (resolveRole(ctx.session.auth).role) {
          case 'knowledge':
            return {
              model: claude(knowledgeModelOf(ctx.session.auth)),
              modelContextWindowTokens: CLAUDE_CONTEXT_TOKENS,
              reasoning: 'low' as const,
              modelOptions: MODEL_OPTIONS,
            };
          case 'suggester':
            return {
              model: claude(SUGGESTER_MODEL),
              modelContextWindowTokens: CLAUDE_CONTEXT_TOKENS,
              modelOptions: MODEL_OPTIONS,
            };
          case 'scheduler':
            return {
              model: claude(SCHEDULER_MODEL),
              modelContextWindowTokens: CLAUDE_CONTEXT_TOKENS,
              modelOptions: MODEL_OPTIONS,
            };
        }
      },
    },
  }),
});
