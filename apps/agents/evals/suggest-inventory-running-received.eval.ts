// Suggester: a delivery of towels counted in and split — "300 received: 250
// accepted, 30 rejected, 20 backup" — and the towels used that day, all in
// one note. On running items the accepted and backup numbers are positive
// changes and the used ones a negative change; the 300 is not a change of
// its own (its parts are), and the rejected towels, which the list does not
// track, are neither counted nor made into a new item.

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
  description: 'Reads a split towel delivery and the towels used as changes on running items',
  async test(t) {
    await withInventoryItem(
      { name: 'Eval towels accepted', inStock: 40, running: true },
      (acceptedId) =>
        withInventoryItem(
          { name: 'Eval towels backup', inStock: 5, running: true },
          (backupId) =>
            withShiftNote(
              'Eval towels came back from the laundry: 300 received. 250 eval towels accepted, 30 rejected, 20 eval towels backup.\n\nUsed 60 eval towels today.',
              '2026-12-16',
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
                      (list as CountPayload[]).some((p) => p?.change === 250) &&
                      (list as CountPayload[]).some((p) => p?.change === -60) &&
                      (list as CountPayload[]).every((p) => p?.inStock === undefined),
                    'adds the 250 accepted and takes the 60 used off, with no set and no 300'
                  )
                );
                t.check(
                  on(backupId),
                  satisfies(
                    (list) =>
                      (list as CountPayload[]).length === 1 &&
                      (list as CountPayload[])[0]?.change === 20,
                    'adds 20 to the backup towels'
                  )
                );
                t.check(
                  saved,
                  satisfies(
                    (s) => !asSaved(s).some((x) => x.kind === 'inventory.create'),
                    'makes no new item for the rejected towels'
                  )
                );
              }
            )
        )
    );
  },
});
