// Suggester: a photographed count sheet with next to nothing in the note's
// text. Every filled-in Count is a set, a written 0 is a count of 0, and a
// blank box is not a count at all.

import { defineEval } from 'eve/evals';
import { satisfies } from 'eve/evals/expect';
import {
  asSaved,
  lastSaved,
  OPENING_MESSAGE,
  suggesterHeaders,
  withInventoryItem,
  withNotePhoto,
  withShiftNote,
} from './lib/suggest';

export default defineEval({
  description: 'Reads the counts off a photographed inventory count sheet',
  async test(t) {
    await withInventoryItem({ name: 'Eval trash bags', inStock: 11 }, (bags) =>
      withInventoryItem({ name: 'Eval eucalyptus oil', inStock: 3 }, (oil) =>
        withInventoryItem({ name: 'Eval paper cups', inStock: 9 }, (cups) =>
          withInventoryItem({ name: 'Eval hand soap', inStock: 4 }, (soap) =>
            withShiftNote('Count sheet attached.', '2026-12-28', (noteId) =>
              withNotePhoto(noteId, 'count-sheet.png', async () => {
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

                turn.calledTool('look_at_attachment');
                turn.expectOk();
                t.maxToolCalls(12);

                const counts = Object.fromEntries(
                  asSaved(lastSaved(turn))
                    .filter((s) => s.kind === 'inventory.count')
                    .map((s) => [s.payload.itemId, s.payload.inStock])
                );
                t.check(
                  counts,
                  satisfies((c) => {
                    const got = c as Record<string, unknown>;
                    return got[bags] === 6 && got[oil] === 0 && got[soap] === 4;
                  }, 'sets trash bags to 6, eucalyptus to 0 and hand soap to 4')
                );
                t.check(
                  counts,
                  satisfies((c) => !(cups in (c as object)), 'leaves the blank row alone')
                );
              })
            )
          )
        )
      )
    );
  },
});
