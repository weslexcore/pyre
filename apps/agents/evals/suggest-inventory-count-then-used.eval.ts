// Suggester: a count of what is on hand and, separately, a number used on
// the same item are two suggestions — the set and the negative change — so
// the used towels come off the counted ones (increases are applied before
// decreases) instead of the count silently swallowing them.

import { defineEval } from 'eve/evals';
import { satisfies } from 'eve/evals/expect';
import {
  asSaved,
  lastSaved,
  OPENING_MESSAGE,
  suggesterHeaders,
  withInventoryItem,
  withShiftNote,
} from './lib/suggest';

type CountPayload = { itemId?: string; inStock?: number; change?: number } | undefined;

export default defineEval({
  description: 'Sets the counted towels and takes the dirty ones off them',
  async test(t) {
    await withInventoryItem({ name: 'Eval towels accepted', inStock: 385 }, (acceptedId) =>
      withInventoryItem({ name: 'Eval towels backup', inStock: 0 }, (backupId) =>
        withShiftNote(
          '328 eval accepted towels, 10 eval backup towels, 338 counted.\n\n54 dirty eval towels',
          '2026-12-02',
          async (noteId) => {
            const response = await t.target.fetch('/eve/v1/session', {
              method: 'POST',
              headers: suggesterHeaders(noteId),
              body: JSON.stringify({ message: OPENING_MESSAGE }),
            });
            const sessionId = response.headers.get('x-eve-session-id');
            await t.require(
              sessionId,
              satisfies((v) => typeof v === 'string', 'session started')
            );
            const turn = await t.target.watchTurn(sessionId as string).result();

            turn.calledTool('get_suggestion_context');
            turn.expectOk();
            t.maxToolCalls(10);

            const counts = asSaved(lastSaved(turn))
              .filter((s) => s.kind === 'inventory.count')
              .map((s) => s.payload as CountPayload);
            const on = (id: string) => counts.filter((p) => p?.itemId === id);
            t.check(
              on(acceptedId),
              satisfies(
                (list) =>
                  (list as CountPayload[]).some((p) => p?.inStock === 328) &&
                  (list as CountPayload[]).some((p) => p?.change === -54),
                'sets 328 on the accepted towels and takes 54 off them'
              )
            );
            t.check(
              on(backupId),
              satisfies(
                (list) => (list as CountPayload[]).some((p) => p?.inStock === 10),
                'sets 10 on the backup towels'
              )
            );
          }
        )
      )
    );
  },
});
