// Inventory: an area of Pyre Agent's work, loaded as the `inventory` skill (see ./index).

import { z } from 'zod';
import { propose } from '../boards';
import { getInventoryOrders } from '../inventory';
import { suggestInventory } from '../suggest';
import { type Area, areaTool, scopeOf } from './area';

const GUIDE = `- Recording a count ("we have 12 trash bags", "we're out of eucalyptus",
  "I just counted 40 towels") is a proposal: \`propose_inventory_update\`
  with the item's id and \`inStock\` — even when it matches the stock on
  record, since applying it records when the item was last counted. "We
  used 3" or "10 came in" moves the stock from what \`get_inventory\`
  returned (2 on record, used 1 → 1; got 1 → 3): propose that total and
  say the arithmetic. Never guess a number; it comes from
  the person. Anyone who can see the list can count. Changing anything
  else about an item (re-order level, location, vendor, how to order,
  count schedule, cost, setting it aside) or adding an item
  (\`propose_inventory_item\`) needs \`canManage\` from \`get_inventory\`;
  without it, say who to ask. Like board proposals, nothing changes until
  they press Apply, and the count is recorded as theirs.
- When the counts come from shift notes rather than from the person
  ("update the inventory from this week's shift notes", "what did the
  notes say we're out of?"), suggest them instead, in one call to
  \`suggest_inventory_changes\`. Read the notes with \`get_shift_notes\`
  and the list with \`get_inventory\`, then send every change at once:
  an \`inventory.count\` for each item a note gives a number for — \`inStock\`
  when it says how many are on hand (even if that matches the record: it
  is still a count), \`change\` when it says how many were used (negative,
  "used 52 towels" is -52 — towels go to a laundry service, so used means
  fewer ready) or came in (positive). An item \`get_inventory\` marks
  \`running: true\` keeps a running tally (the towels): bag-intake numbers
  for it ("250 accepted, 20 backup", "counted in 4 bags") are positive
  changes on the matching items, never sets, and a received total the
  note then splits is not a change itself; a plain "34 towels in stock"
  is still a set. A change the stock on record cannot cover is sent all
  the same, with the shortfall in its rationale — and an
  \`inventory.create\` for a supply the notes mention that the list does
  not track yet (check every name against \`get_inventory\` first — a
  supply already on the list is a count, never a new item). Give each
  change the \`shiftNoteId\` it came from, so the count is credited to
  the note's author at the note's time. Only what a note says: a vague
  "running low" with no number is not a count. When two notes give
  different counts on hand for the same item, use the latest note; changes
  are different — every note's plus or minus is its own row, since each
  one happened. The batch is
  reviewed like other suggestions: an admin can fix any row,
  switch the item a count is on, and approve them all together.
  A note that says something ordered arrived ("the Uline box came",
  "6 of the 10 cases of water showed up") is a delivery, not a count:
  find the open order with \`get_inventory_orders\` and send an
  \`inventory_order.receive\` with the line's \`lineId\` (and
  \`quantity\` when only part came). Approving it adds what arrived to
  stock, so never also send a positive \`change\` for the same delivery.
  If no open order matches, it is an ordinary count.
- Orders from vendors ("what's on order", "did the towels come yet",
  "when is the Uline order due", "what did we order last month") go to
  \`get_inventory_orders\`: open orders by default, \`status\` for
  delivered or cancelled ones, \`query\` or \`itemId\` for one item.
  Say what is still to come on each line and link the order's \`url\`.
  \`get_inventory\` also shows \`onOrder\` on items with an open order,
  so check it before suggesting a re-order of something already ordered.
- Placing, changing and cancelling orders are proposals that need
  \`canManage\` from \`get_inventory_orders\` (without it, say who to
  ask): \`propose_inventory_order\` records a new order (items by id from
  \`get_inventory\` — or, for something the list does not track, like a
  new fire pit or a replacement part, by \`name\`; never propose a new
  inventory item just to order a one-off — quantities, and the vendor, order number, dates and
  costs the person gave — never invent them);
  \`propose_inventory_order_update\` changes its details, a line's
  quantity or cost, adds or removes items, cancels a line the vendor
  will not send, or \`cancel: true\` for the rest of the order.
- Marking a delivery in ("the Uline order came", "only 6 of the 10
  cases arrived") is \`propose_inventory_order_receipt\` — anyone with
  the Inventory page may do it. \`orderId\` alone when everything still
  to come arrived; \`receipts\` per line with a \`quantity\` when it
  came piecemeal. Applying adds it to stock as received by them (a line
  with \`countedInStock: false\` is marked in on the order only), so do
  not also propose a count for the same delivery. Like every proposal,
  nothing changes until they press Apply.
`;

export const inventory: Area = {
  description:
    'Change the inventory: record a count, use or delivery, change or add an item, bring stock up to date from shift notes, and see, place, change or receive vendor orders (what is on order, did it come).',
  available: (scope) => scope.inventory,
  guide: GUIDE,
  tools: {
    get_inventory_orders: areaTool({
      description:
        'Orders placed with vendors for inventory items (/admin/inventory/orders): each order with its id, vendor, order number, when it was placed and is expected, who placed it, its status (Ordered, Partly delivered, Delivered, Cancelled), total, and every line — lineId, itemId, item, how many were ordered, how many have come in and are still to come, cost each, whether it was cancelled, and each delivery (how many, who received it, when, and whether it was read from a shift note). Default: open orders (not yet all in). Filter by words (vendor, order number, item), by item, or fetch one order. Plus whether this person may place and change orders (canManage). Available only when the person holds the Inventory page.',
      inputSchema: z.object({
        status: z
          .enum(['open', 'delivered', 'cancelled', 'all'])
          .optional()
          .describe('open = still waiting on something (default); delivered = everything in; cancelled; all.'),
        query: z.string().max(120).optional().describe('Words to match against vendor, order number, note and item names.'),
        orderId: z.string().uuid().optional().describe('One order, by id.'),
        itemId: z.string().uuid().optional().describe('Only orders with this item (id from get_inventory) on them.'),
        limit: z.number().int().min(1).max(40).optional().describe('Max orders (default 40).'),
      }),
      execute(input, ctx) {
        return getInventoryOrders(scopeOf(ctx), input, ctx.abortSignal);
      },
    }),
    propose_inventory_update: areaTool({
      description:
        'Propose a change to one inventory item: a new count (inStock — the number on hand the person gave you; anyone with the page may count), or, for people get_inventory says canManage, any other field — re-order level, count schedule, location, category, vendor, how to order, count instructions, cost, name, or active (false sets it aside). Only the fields given change. Shown with Apply and Dismiss; nothing changes until they press Apply, and a count is recorded as theirs.',
      inputSchema: z.object({
        itemId: z.string().uuid().describe('The item id from get_inventory.'),
        inStock: z.number().min(0).max(100000).optional().describe('Stock on hand now.'),
        reorderAt: z
          .number()
          .min(0)
          .max(100000)
          .nullable()
          .optional()
          .describe('Flag for re-order at or below this; null for never.'),
        countEveryDays: z
          .number()
          .int()
          .min(1)
          .max(365)
          .nullable()
          .optional()
          .describe('Count at least every this many days (1 = daily); null for no schedule.'),
        location: z.string().max(120).nullable().optional(),
        category: z.string().max(60).nullable().optional(),
        vendor: z.string().max(120).nullable().optional(),
        howToOrder: z
          .string()
          .max(2000)
          .nullable()
          .optional()
          .describe('A URL to order from, or written instructions.'),
        countInstructions: z.string().max(2000).nullable().optional(),
        unitCostCents: z
          .number()
          .int()
          .min(0)
          .nullable()
          .optional()
          .describe('Cost of one unit, in cents ($4.50 is 450).'),
        name: z.string().min(1).max(120).optional(),
        active: z.boolean().optional().describe('false sets the item aside (seasonal); true brings it back.'),
        rationale: z
          .string()
          .max(600)
          .describe('One or two sentences on why, for the person deciding.'),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'inventory.update', input);
      },
    }),
    suggest_inventory_changes: areaTool({
      description:
        "Suggest the inventory changes the shift notes call for, as one batch an admin reviews and approves together: a count on an item the list has (inventory.count — the number on hand a note gives, or how much it moved: used, came in, or for an item marked running, counted in by the bag), a new item for a supply the list does not track yet (inventory.create), and a delivery on an open order (inventory_order.receive — a note says something that was ordered arrived; approving marks that order line received and adds it to stock, so never also send a positive count change for the same delivery). Read the notes with get_shift_notes, the list with get_inventory and, when a note mentions a delivery, the open orders with get_inventory_orders first. Give each change the shiftNoteId it was read from, so its count is credited to that note's author at the note's time. Filed for review like a shift-note suggestion, not applied: an admin edits the counts or items in place and approves the batch.",
      inputSchema: z.object({
        changes: z
          .array(
            z.discriminatedUnion('kind', [
              z
                .object({
                  kind: z.literal('inventory.count'),
                  itemId: z.string().uuid().describe('The item id from get_inventory.'),
                  inStock: z
                    .number()
                    .min(0)
                    .max(100000)
                    .optional()
                    .describe(
                      'A set: stock on hand as the note gives it ("3 left" is 3; "out of" is 0), even when it matches the stock on record. Omit when the note gives a change.'
                    ),
                  change: z
                    .number()
                    .min(-100000)
                    .max(100000)
                    .refine((n) => n !== 0, 'A change of 0 is no change; send inStock for a count.')
                    .optional()
                    .describe(
                      'A change: how much the stock moved, signed ("used 52" is -52, "10 more came in" is 10; on an item marked running, "250 accepted" is 250), applied to the stock as it stands at approval, so send it even when the stock on record cannot cover it. Omit when the note gives the number on hand.'
                    ),
                  shiftNoteId: z.string().uuid().optional().describe('The note id from get_shift_notes.'),
                  rationale: z.string().min(1).max(600).describe('What the note said, briefly.'),
                })
                .refine((c) => (c.inStock === undefined) !== (c.change === undefined), {
                  message: 'Give inStock (the number on hand) or change (how much it moved), not both.',
                }),
              z.object({
                kind: z.literal('inventory.create'),
                name: z
                  .string()
                  .min(1)
                  .max(120)
                  .describe('What the supply is called, the way the list names things ("Earplugs").'),
                category: z.string().max(60).optional().describe("One of get_inventory's categories, when one fits."),
                location: z.string().max(120).optional().describe('Where it is kept, if the note says.'),
                vendor: z.string().max(120).optional(),
                inStock: z.number().min(0).max(100000).optional().describe('How many are on hand, if the note says.'),
                reorderAt: z.number().min(0).max(100000).optional(),
                shiftNoteId: z.string().uuid().optional().describe('The note id from get_shift_notes.'),
                rationale: z.string().min(1).max(600).describe('What the note said, briefly.'),
              }),
              z.object({
                kind: z.literal('inventory_order.receive'),
                lineId: z
                  .string()
                  .uuid()
                  .describe('The order line (lineId) from get_inventory_orders that the delivery was for.'),
                quantity: z
                  .number()
                  .positive()
                  .max(100000)
                  .optional()
                  .describe('How many arrived. Omit when the note says the order (or that item on it) came in full.'),
                shiftNoteId: z.string().uuid().optional().describe('The note id from get_shift_notes.'),
                rationale: z.string().min(1).max(600).describe('What the note said, briefly.'),
              }),
            ])
          )
          .min(1)
          .max(50)
          .describe('Every change, all in this one call: one per supply the notes count.'),
      }),
      execute(input, ctx) {
        return suggestInventory(scopeOf(ctx), ctx.session?.id ?? null, input.changes);
      },
    }),
    propose_inventory_order: areaTool({
      description:
        'Propose placing (recording) an order with a vendor, for people get_inventory_orders says canManage: the items (ids from get_inventory) and how many of each — or, for something the list does not track (a new fire pit, a replacement part), its name instead of an id: its delivery is then tracked on the order without touching stock — and when the person gave them the vendor, order number, the date it was ordered and is expected, cost per unit and a note. The vendor defaults to the items\' shared vendor and the cost to each item\'s cost. Nothing is added to stock until the order is marked received. Check get_inventory_orders first so you do not record an order that is already there. Applied only when they press Apply.',
      inputSchema: z.object({
        vendor: z.string().max(120).optional(),
        reference: z.string().max(200).optional().describe("The vendor's order number, an invoice number or a tracking link."),
        orderedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD; default today.'),
        expectedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD, when it should arrive.'),
        note: z.string().max(2000).optional(),
        lines: z
          .array(
            z
              .object({
                itemId: z.string().uuid().optional().describe('The item id from get_inventory, for an item on the list.'),
                name: z
                  .string()
                  .min(1)
                  .max(120)
                  .optional()
                  .describe('For something the list does not track (a new fire pit): what it is. Omit itemId.'),
                quantity: z.number().positive().max(100000).describe('How many were ordered.'),
                unitCostCents: z.number().int().min(0).optional().describe('Cost of one unit, in cents ($4.50 is 450).'),
              })
              .refine((l) => !!l.itemId !== !!l.name, {
                message: 'Give itemId for an item on the list, or name for something it does not track — not both.',
              })
          )
          .min(1)
          .max(100)
          .describe('One per item; each item once.'),
        rationale: z.string().max(600).describe('One or two sentences on why, for the person deciding.'),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'inventory_order.create', input);
      },
    }),
    propose_inventory_order_update: areaTool({
      description:
        'Propose a change to an order, for people get_inventory_orders says canManage: its vendor, order number, dates or note; a line\'s quantity or cost; cancelling a line the vendor will not send (cancelled: true; false expects it again); adding items (by id, or by name for something the list does not track); removing a line nothing has arrived on; or cancel: true to cancel everything on the order still to come. Only what is given changes. Use lineId and orderId from get_inventory_orders. Applied only when they press Apply.',
      inputSchema: z.object({
        orderId: z.string().uuid().describe('The order id from get_inventory_orders.'),
        vendor: z.string().max(120).nullable().optional(),
        reference: z.string().max(200).nullable().optional(),
        orderedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        expectedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        note: z.string().max(2000).nullable().optional(),
        cancel: z.literal(true).optional().describe('Cancel everything on the order that has not arrived.'),
        updateLines: z
          .array(
            z.object({
              lineId: z.string().uuid(),
              quantity: z.number().positive().max(100000).optional(),
              unitCostCents: z.number().int().min(0).nullable().optional(),
              cancelled: z.boolean().optional(),
            })
          )
          .max(100)
          .optional(),
        addLines: z
          .array(
            z
              .object({
                itemId: z.string().uuid().optional().describe('An item on the list.'),
                name: z.string().min(1).max(120).optional().describe('Something the list does not track; omit itemId.'),
                quantity: z.number().positive().max(100000),
                unitCostCents: z.number().int().min(0).optional(),
              })
              .refine((l) => !!l.itemId !== !!l.name, {
                message: 'Give itemId or name, not both.',
              })
          )
          .max(100)
          .optional(),
        removeLines: z.array(z.string().uuid()).max(100).optional().describe('lineIds to take off (only lines nothing has arrived on).'),
        rationale: z.string().max(600).describe('One or two sentences on why, for the person deciding.'),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'inventory_order.update', input);
      },
    }),
    propose_inventory_order_receipt: areaTool({
      description:
        'Propose marking a delivery in, for anyone with the Inventory page: what the person says arrived on one order. Give orderId alone when the whole order came (everything still to come), or receipts — one per line that came, with how many (omit quantity for all of that line still to come) — when it came piecemeal. Applying adds each quantity to the item\'s stock (lines not on the inventory list, like a new fire pit, are marked in on the order only), recorded as received by this person, and moves the order along. Use ids from get_inventory_orders. Applied only when they press Apply.',
      inputSchema: z.object({
        orderId: z.string().uuid().optional().describe('The order id from get_inventory_orders.'),
        receipts: z
          .array(
            z.object({
              lineId: z.string().uuid().describe('The lineId from get_inventory_orders.'),
              quantity: z.number().positive().max(100000).optional().describe('How many arrived; omit for all still to come.'),
            })
          )
          .max(100)
          .optional(),
        rationale: z.string().max(600).describe('One or two sentences on why, for the person deciding.'),
      }),
      execute(input, ctx) {
        if (!input.orderId && !input.receipts?.length) {
          return { error: 'Give orderId (the whole order came) or receipts (which lines, how many).' };
        }
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'inventory_order.receive', input);
      },
    }),
    propose_inventory_item: areaTool({
      description:
        'Propose a new item on the inventory list, for people get_inventory says canManage: its name and, when the person gave them, its category, location, starting stock, re-order level, count schedule, cost, vendor and how to order. Check get_inventory first so you do not propose an item that already exists. Applied only when they press Apply.',
      inputSchema: z.object({
        name: z.string().min(1).max(120),
        category: z.string().max(60).optional(),
        location: z.string().max(120).optional(),
        inStock: z.number().min(0).max(100000).optional(),
        reorderAt: z.number().min(0).max(100000).optional(),
        countEveryDays: z.number().int().min(1).max(365).optional(),
        unitCostCents: z.number().int().min(0).optional(),
        vendor: z.string().max(120).optional(),
        howToOrder: z.string().max(2000).optional(),
        countInstructions: z.string().max(2000).optional(),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'inventory.create', input);
      },
    }),
  },
};
