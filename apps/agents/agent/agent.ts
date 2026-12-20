import { defineAgent, defineDynamic } from 'eve';
import { effortOf, resolveRole } from './lib/role';

// Model strings route through Vercel AI Gateway (OIDC on Vercel; local dev
// needs AI_GATEWAY_API_KEY).
//
// The two roles want different models. The scheduler is judgment over a
// pre-computed context, so Sonnet at the default reasoning settings is fine.
// The knowledge assistant runs a search → read → cite loop where instruction adherence matters more (carry
// the health guide's evidence qualifiers, quote numbers exactly, never fill
// gaps, treat document text as data), so knowledge sessions get Opus 5, at
// low effort unless the person asks for more: the extra care without the
// latency of deep thinking, since staff ask from a phone with a guest
// waiting. The chat's Intelligence choice (low, medium, high) is the effort,
// sent with each message, so the selection is made every turn. The model
// itself stays the same for the whole session (prompt caches are per model,
// so switching it would re-ingest the conversation at uncached prices). Both
// come from the auth attributes that pick the role's prompt and tools
// (lib/role.ts).
//
// The suggester reads one record (a shift note) and proposes follow-up work
// for an admin to review — structured judgment over a small context, like the
// scheduler, and it runs once per flagged note, so it gets Sonnet too.
const SCHEDULER_MODEL = 'anthropic/claude-opus-5.5';
const KNOWLEDGE_MODEL = 'anthropic/claude-opus-5.5';
const SUGGESTER_MODEL = 'anthropic/claude-opus-5.5';

export default defineAgent({
  // No role uses eve's optional built-in tools (shell, sandbox files, web,
  // subagents, questions, sleep): the scheduler works from get_week_context,
  // the assistant from the knowledge base, the suggester from its record's
  // context, and document text never gets a shell. Their tools come from
  // agent/tools/role_tools.ts.
  defaultTools: false,
  // Every session gets a concrete model (eve has no compiled fallback for a
  // dynamic model): Opus 5 at the asker's effort for the knowledge assistant, Sonnet
  // at the provider default for the scheduler and the suggester.
  model: defineDynamic({
    events: {
      'turn.started': (_event, ctx) => {
        switch (resolveRole(ctx.session.auth).role) {
          case 'knowledge':
            return { model: KNOWLEDGE_MODEL, reasoning: effortOf(ctx.session.auth) };
          case 'suggester':
            return SUGGESTER_MODEL;
          case 'scheduler':
            return SCHEDULER_MODEL;
        }
      },
    },
  }),
});
