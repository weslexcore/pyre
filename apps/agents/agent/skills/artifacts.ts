// The `artifacts` skill: how to write the pages create_artifact and
// update_artifact take. Pyre Agent's alone (the knowledge role), like the
// tools it is about; load_skill, which reads it, is in role_tools.ts for the
// same reason. Resolved every turn, so a conversation that was open across a
// deploy gets it too.

import { defineDynamic, defineSkill } from 'eve/skills';
import { ARTIFACT_SKILL, ARTIFACT_SKILL_DESCRIPTION } from '../lib/prompts/artifacts';
import { resolveRole } from '../lib/role';

export default defineDynamic({
  events: {
    'turn.started': (_event, ctx) =>
      resolveRole(ctx.session.auth).role === 'knowledge'
        ? defineSkill({ description: ARTIFACT_SKILL_DESCRIPTION, markdown: ARTIFACT_SKILL })
        : null,
  },
});
