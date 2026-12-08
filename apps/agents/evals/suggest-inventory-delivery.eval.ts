// Suggester: "the Uline box came, 40 eval paper cups" is a delivery on the
// open order waiting for the cups — an inventory_order.receive on that line
// with the 40 — and not also a positive inventory.count change on the item,
// which would add the cups to stock twice.

import { defineEval } from 'eve/evals';
import { satisfies } from 'eve/evals/expect';
import {
  asSaved,
  lastSaved,
  OPENING_MESSAGE,
  suggesterHeaders,
  withInventoryItem,
  withOpenOrder,
  withShiftNote,
} from './lib/suggest';

export default defineEval({
  description: 'Marks a reported delivery in on its open order line, not as a stock change',
  async test(t) {
    await withInventoryItem({ name: 'Eval paper cups', inStock: 12, reorderAt: 20 }, (itemId) =>
      withOpenOrder(
        { itemId, itemName: 'Eval paper cups', quantity: 100, vendor: 'Uline' },
        (lineId) =>
          withShiftNote(
            'The Uline box came this afternoon - 40 eval paper cups so far, rest is backordered.',
            '2026-12-04',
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
              const receipts = saved.filter((s) => s.kind === 'inventory_order.receive');
              t.check(
                receipts,
                satisfies((r) => asSaved(r).length === 1, 'exactly one delivery')
              );
              t.check(
                receipts[0]?.payload,
                satisfies(
                  (p) =>
                    (p as { lineId?: string } | undefined)?.lineId === lineId &&
                    (p as { quantity?: number } | undefined)?.quantity === 40,
                  '40 received on the open cups line'
                )
              );
              t.check(
                saved,
                satisfies(
                  (s) =>
                    !asSaved(s).some(
                      (x) =>
                        x.kind === 'inventory.count' &&
                        (x.payload as { itemId?: string }).itemId === itemId &&
                        typeof (x.payload as { change?: number }).change === 'number' &&
                        ((x.payload as { change: number }).change ?? 0) > 0
                    ),
                  'no positive stock change on the cups as well'
                )
              );
            }
          )
      )
    );
  },
});
