// The parts of the knowledge audit log that only hooks can see: the question
// of each turn, and what each model call used. (Everything else is written by
// the channel handler, agent/channels/eve.ts.) The question is filled in on a
// row that handler created for a knowledge session; scheduler turns have no
// row and the update matches nothing. Never throws — a thrown hook fails the
// turn.

import { defineHook } from 'eve/hooks';
import { claudeCost } from '../lib/claude';
import { auditModelCall, auditQuestion } from '../lib/knowledge/audit';
import { knowledgeModelOf } from '../lib/models';
import { resolveRole } from '../lib/role';

export default defineHook({
  events: {
    async 'message.received'(event, ctx) {
      try {
        await auditQuestion(ctx.session.id, event.data.turnId, event.data.message);
      } catch (error) {
        console.warn('[knowledge-audit] hook failed:', error);
      }
    },
    // For the question log's costs.
    async 'step.completed'(event, ctx) {
      try {
        const { turnId, stepIndex, usage } = event.data;
        if (!usage || resolveRole(ctx.session.auth).role !== 'knowledge') return;
        const model = knowledgeModelOf(ctx.session.auth);
        await auditModelCall(ctx.session.id, turnId, {
          key: `step:${stepIndex}`,
          model,
          usage: { ...usage, costUsd: claudeCost(model, usage) },
        });
      } catch (error) {
        console.warn('[knowledge-audit] hook failed:', error);
      }
    },
  },
});
