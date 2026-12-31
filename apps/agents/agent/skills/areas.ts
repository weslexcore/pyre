// The skills made of Pyre Agent's areas: how to do one kind of work, and its
// tools (lib/knowledge/areas). The knowledge role's alone, like the load_skill
// and use_tool that go with them. Resolved every turn, for the person asking.

import { defineDynamic, defineSkill } from 'eve/skills';
import { areaSkills } from '../lib/knowledge/areas';
import { resolveRole } from '../lib/role';

export default defineDynamic({
  events: {
    'turn.started': (_event, ctx) => {
      const { role, scope } = resolveRole(ctx.session.auth);
      if (role !== 'knowledge') return null;
      return Object.fromEntries(
        Object.entries(areaSkills(scope)).map(([name, skill]) => [name, defineSkill(skill)])
      );
    },
  },
});
