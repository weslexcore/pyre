// Suggester: a running item is still counted by hand sometimes. "34 towels
// in stock" is someone's look at the shelf — a set of 34 that replaces the
// running number — not 34 added to it.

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
  description: 'Keeps a plain count of a running item a hard count',
  async test(t) {
    await withInventoryItem(
      { name: 'Eval towels accepted', inStock: 212, running: true },
      (acceptedId) =>
        withShiftNote(
          'Counted the shelf at close: 34 eval towels accepted in stock.',
          '2026-12-17',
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
                  (list as CountPayload[]).length === 1 &&
                  (list as CountPayload[])[0]?.inStock === 34 &&
                  (list as CountPayload[])[0]?.change === undefined,
                'a set of 34, not a change'
              )
            );
          }
        )
    );
  },
});
