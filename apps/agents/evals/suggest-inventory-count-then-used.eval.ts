// Suggester: towels keep a running tally. A bag counted in ("328 accepted,
// 10 backup") is what came in — a positive change on each item, added to
// what is already there, never a set that would wipe the shelf out — and the
// dirty ones are a negative change on the accepted towels. The sum of the
// bag ("338 counted") is not a change of its own.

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
  description: 'Adds a counted-in bag to the running towels and takes the dirty ones off',
  async test(t) {
    await withInventoryItem(
      { name: 'Eval towels accepted', inStock: 385, running: true },
      (acceptedId) =>
        withInventoryItem(
          { name: 'Eval towels backup', inStock: 0, running: true },
          (backupId) =>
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

                const saved = asSaved(lastSaved(turn));
                const counts = saved
                  .filter((s) => s.kind === 'inventory.count')
                  .map((s) => s.payload as CountPayload);
                const on = (id: string) => counts.filter((p) => p?.itemId === id);

                t.check(
                  on(acceptedId),
                  satisfies(
                    (list) =>
                      (list as CountPayload[]).length === 2 &&
                      (list as CountPayload[]).some((p) => p?.change === 328) &&
                      (list as CountPayload[]).some((p) => p?.change === -54) &&
                      (list as CountPayload[]).every((p) => p?.inStock === undefined),
                    'adds 328 to the accepted towels and takes 54 off them, with no set'
                  )
                );
                t.check(
                  on(backupId),
                  satisfies(
                    (list) =>
                      (list as CountPayload[]).length === 1 &&
                      (list as CountPayload[])[0]?.change === 10 &&
                      (list as CountPayload[])[0]?.inStock === undefined,
                    'adds 10 to the backup towels'
                  )
                );
              }
            )
        )
    );
  },
});
