// A published session with no recognised type tag. Type is TAG-DRIVEN
// everywhere downstream (lib/momence-events.ts). Which tags count is set on
// the page, for the lint alone, so the message only mentions the confirmation
// email when the email's own tags miss the session too: an untagged session gets the
// generic confirmation email instead of the Open Hours / Social / Guided one,
// and the landing page cannot put it in a category.

import { DEFAULT_SESSION_TYPE, sessionTypeForTags } from '@/lib/momence-events';
import { type NormalizedSession, toRef } from '../feed';
import type { RuleDefinition, RuleFinding } from './rule';

export const untagged: RuleDefinition = {
  kind: 'untagged',
  title: 'Untagged sessions',
  description:
    'Published sessions with no session-type tag. Which tags count is set under Tags and timing.',
  builtIn: true,
  defaults: {},
  fields: [],
  run(sessions: NormalizedSession[]): RuleFinding[] {
    return sessions
      .filter((s) => s.isPublished && !s.isSpecialEvent && s.type === DEFAULT_SESSION_TYPE)
      .sort((a, b) => a.start - b.start || a.id - b.id)
      .map((s) => ({
        rule: 'untagged',
        severity: 'fix',
        key: `untagged:${s.id}`,
        session: toRef(s),
        message:
          s.tags.length > 0
            ? `Tagged "${s.tags.join('", "')}", which is not a session type${
                sessionTypeForTags(s.tags) === DEFAULT_SESSION_TYPE
                  ? '; guests get the generic confirmation'
                  : ''
              }`
            : 'No session tag; guests get the generic confirmation and the site has no category for it',
      }));
  },
};
