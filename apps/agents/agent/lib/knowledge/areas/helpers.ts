// Helpers: an area of Pyre Agent's work, loaded as the `helpers` skill (see ./index).

import { webFetch } from 'eve/tools/web_fetch';
import { auditModelCall } from '../audit';
import { delegate, delegateInput, webHelperTools } from '../helpers';
import { type FetchedPage } from '../web';
import { askedUrls, sessionKnownUrls } from '../web-state';
import { intelligenceOf } from '../../role';
import { type Area, areaTool, scopeOf } from './area';

const GUIDE = `\`delegate\` hands parts of a question to helpers that work at the same time,
each on a model you choose, and returns their reports. Most questions do not
need it: answer them yourself, and make your own lookups side by side.

- Use it when splitting makes the answer better or clearly faster: several
  separate things to research (three vendors, two regulations and a
  manual), or a lot of material to read and boil down (a season of shift
  notes, a long PDF) that you need only the gist of. One search, one
  document, or parts that depend on each other are not worth it.
- Pick the lowest level that can do the part. \`low\` looks things up, reads
  and extracts, and does most web research. \`medium\` compares and judges
  several sources. \`high\` is for the rare part that is hard analysis in
  itself. No helper runs above the level this message is answered at.
- You plan, check and write. Give each helper everything it needs, with no
  overlap between them, in one call. Then judge the reports, settle where they
  disagree, look up what is missing, and write the answer yourself. Never
  paste a report in as the answer.
- A helper cannot propose, suggest, email or change anything. Do those
  yourself, from what you checked.
- What you put in a \`web\` task can end up in a search: the rule about
  keeping Pyre's information in applies to it.
- Keep the links from the reports and cite them like your own lookups. Do not
  mention helpers unless the person asks how you worked.
`;

export const helpers: Area = {
  description:
    'Split a large question between helpers that work at the same time, each on a model you choose: several separate things to research, or a lot to read and boil down.',
  available: () => true,
  guide: GUIDE,
  tools: {
    delegate: areaTool({
      description:
        'Hand self-contained parts of a question to helpers that work at the same time, each on a model you pick, and get their reports back together. Only when splitting makes the answer better or clearly faster: several separate things to research, or a lot to read and boil down. Not for anything a few lookups of your own would settle. Helpers only read, see nothing of this conversation, and work either in Pyre\'s records or on the web. Put every part in one call.',
      inputSchema: delegateInput,
      execute(input, ctx) {
        const sessionId = ctx.session?.id ?? null;
        return delegate(input.tasks, {
          scope: scopeOf(ctx),
          ceiling: intelligenceOf(ctx.session?.auth),
          today: new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }),
          signal: ctx.abortSignal,
          webTools: (signal) =>
            webHelperTools({
              known: sessionKnownUrls(sessionId),
              asked: () => askedUrls(sessionId),
              page: async (url) =>
                (await webFetch.execute({ url, format: 'markdown' }, ctx)) as FetchedPage,
              signal,
            }),
          onUsage: async (index, task, model, usage) => {
            if (!sessionId || !ctx.session?.turn) return;
            await auditModelCall(sessionId, ctx.session.turn.id, {
              key: `helper:${ctx.callId}:${index}`,
              model,
              helper: task.title,
              usage,
            });
          },
        });
      },
    }),
  },
};
