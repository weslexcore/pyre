// Save the suggester's proposals for admin review via the integrations app,
// which checks each against the live boards, cards and SOPs (edits, new
// sections and new documents) and files them as
// pending. Validation errors come back verbatim (with the index of the
// suggestion to fix) so the model can correct and resubmit. The run and the
// record come from the session's auth, never from the model. A session with
// no run (evals), or AGENT_FORCE_DRY_RUN=1, validates without writing.

import { z } from 'zod';
import { postAgentApi } from '../api';
import type { SuggestTarget } from '../role';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const timeString = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24-hour');

/**
 * For a count, new item or delivery read out of a reply rather than the note itself:
 * the reply's replyId from get_suggestion_context, so the count is credited
 * to whoever wrote the reply, when they wrote it.
 */
const fromReply = {
  replyId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Only when the number comes from a reply, not the note: that reply's replyId from note.replies in get_suggestion_context."
    ),
};

const common = {
  rationale: z
    .string()
    .min(1)
    .max(2000)
    .describe('One or two sentences for the admin: why this, and why this board or card.'),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('How sure you are the admin will want this, 0–1.'),
};

/** A whole photographed count sheet; the integrations app's MAX_INVENTORY_PER_RUN is the same. */
const MAX_INVENTORY_CHANGES = 150;

export const saveSuggestionsInput = z.object({
  suggestions: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('board_card.create'),
          ...common,
          payload: z.object({
            board: z.string().min(1).describe('A board slug from get_suggestion_context.'),
            columnKey: z
              .string()
              .optional()
              .describe("An open column's key; omit for the board's first open column."),
            title: z.string().min(1).max(200).describe('Short and imperative.'),
            notesMd: z
              .string()
              .max(4000)
              .optional()
              .describe('What whoever picks it up needs to know.'),
            dueDate: dateString
              .optional()
              .describe(
                'When the note or a reply states or implies one ("by Friday", "before Saturday\'s event", "tomorrow"); otherwise omit and it follows from severity and importance.'
              ),
            assigneeEmails: z
              .array(z.string().email())
              .min(1)
              .max(5)
              .optional()
              .describe(
                'Who should do it, when the note or a reply says or clearly implies it ("Sam, can you order a case?", "I\'ll call the plumber tomorrow"): their emails from staff (or note.authorEmail / a reply\'s authorEmail). Omit when nobody is named and it falls to the board\'s default assignee.'
              ),
            severity: z
              .enum(['critical', 'high', 'medium', 'low'])
              .describe('How bad it is if nobody acts.'),
            importance: z
              .enum(['high', 'medium', 'low'])
              .describe('How much the work matters to the business.'),
            properties: z
              .record(
                z.string(),
                z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
              )
              .optional()
              .describe(
                "Answers to the board's fields, by field key; only ones the note supports."
              ),
          }),
        }),
        z.object({
          kind: z.literal('board_card.comment'),
          ...common,
          payload: z.object({
            cardId: z.string().uuid().describe('An open card from search_open_cards.'),
            note: z.string().min(1).max(3000).describe('What is new since the card was filed.'),
          }),
        }),
        z.object({
          kind: z.literal('sop.edit'),
          ...common,
          payload: z.object({
            slug: z.string().min(1),
            baseVersion: z
              .number()
              .int()
              .min(1)
              .describe('The version read_sop_for_edit returned.'),
            edits: z
              .array(
                z.union([
                  z.object({
                    find: z
                      .string()
                      .min(1)
                      .describe('Exact text from the document, long enough to match one place.'),
                    replace: z.string().describe('What it becomes; empty to delete it.'),
                  }),
                  z.object({
                    section: z
                      .string()
                      .min(1)
                      .max(20000)
                      .describe(
                        'A whole new section in markdown, starting with its own heading at the level of its neighbours ("## Late arrivals\n\n- …").'
                      ),
                    before: z
                      .string()
                      .max(200)
                      .optional()
                      .describe(
                        'The existing heading line it goes before, exactly as read_sop_for_edit shows it; omit to add it at the end.'
                      ),
                  }),
                ])
              )
              .min(1)
              .max(20),
            changeNote: z.string().min(1).max(300).describe('The change, in plain words.'),
          }),
        }),
        z.object({
          kind: z.literal('sop.create'),
          ...common,
          payload: z.object({
            title: z.string().min(1).max(200).describe('A plain title in the library\'s style.'),
            category: z
              .string()
              .min(1)
              .max(60)
              .describe(
                'The library section to file it under: one list_sops already uses when one fits.'
              ),
            contentMd: z
              .string()
              .min(1)
              .max(100000)
              .describe(
                'The whole document in markdown: a one-line purpose, then ## sections. Only what the note and its replies actually say.'
              ),
            viewRoles: z
              .array(z.enum(['staff', 'shift_lead', 'admin']))
              .min(1)
              .max(3)
              .optional()
              .describe('Who may read it; omit for everyone.'),
          }),
        }),
        z.object({
          kind: z.literal('shift_assignment.update'),
          ...common,
          payload: z
            .object({
              assignmentId: z
                .string()
                .uuid()
                .describe("The person's assignmentId from find_shift_assignments."),
              startsAt: timeString
                .optional()
                .describe('When they actually started; omit when the note only changes the end.'),
              endsAt: timeString
                .optional()
                .describe(
                  'When they actually finished; omit when the note only changes the start.'
                ),
            })
            .refine((p) => p.startsAt !== undefined || p.endsAt !== undefined, {
              message: 'Give startsAt, endsAt, or both.',
            }),
        }),
        z.object({
          kind: z.literal('inventory.count'),
          ...common,
          ...fromReply,
          payload: z
            .object({
              itemId: z
                .string()
                .uuid()
                .describe("The item's itemId from the inventory list in get_suggestion_context."),
              inStock: z
                .number()
                .min(0)
                .max(100000)
                .optional()
                .describe(
                  'A set: the number on hand as the note gives it ("3 rolls left" is 3; "34 towels in stock" is 34; "out of" is 0). Send it even when it matches the stock on record: that is still a count. Omit when the note gives a change instead.'
                ),
              change: z
                .number()
                .min(-100000)
                .max(100000)
                .refine((n) => n !== 0, 'A change of 0 is no change; send inStock for a count.')
                .optional()
                .describe(
                  'A change: how much the stock moved, signed. "Used 52" is -52, "got 10 in" is 10; on an item marked running, a bag counted in ("250 accepted") is 250. Applied to the stock as it stands when an admin approves, so send it even when the stock on record cannot cover it. Omit when the note gives the number on hand.'
                ),
            })
            .refine((p) => (p.inStock === undefined) !== (p.change === undefined), {
              message: 'Give inStock (the number on hand) or change (how much it moved), not both.',
            }),
        }),
        z.object({
          kind: z.literal('inventory.create'),
          ...common,
          ...fromReply,
          payload: z.object({
            name: z
              .string()
              .min(1)
              .max(120)
              .describe(
                'What the supply is called, plainly and the way the list names things ("Earplugs", "Peppermint oil").'
              ),
            category: z
              .string()
              .max(60)
              .optional()
              .describe('A category the inventory list already uses, when one fits.'),
            location: z.string().max(120).optional().describe('Where it is kept, if the note says.'),
            vendor: z.string().max(120).optional().describe('Who it comes from, if the note says.'),
            inStock: z
              .number()
              .min(0)
              .max(100000)
              .optional()
              .describe('How many are on hand, if the note gives a number; omit otherwise.'),
            reorderAt: z
              .number()
              .min(0)
              .max(100000)
              .optional()
              .describe('Only when the note says when to re-order.'),
          }),
        }),
        z.object({
          kind: z.literal('inventory_order.receive'),
          ...common,
          ...fromReply,
          payload: z.object({
            lineId: z
              .string()
              .uuid()
              .describe("The order line's lineId from openOrders in get_suggestion_context."),
            quantity: z
              .number()
              .gt(0)
              .max(100000)
              .optional()
              .describe(
                'How many arrived, in the item\'s units, when the note says. Omit when the note says the order (or this item on it) came without a number: everything still to come on the line.'
              ),
          }),
        }),
      ])
    )
    .max(MAX_INVENTORY_CHANGES + 8)
    .refine((list) => list.filter((s) => s.kind.startsWith('inventory')).length <= MAX_INVENTORY_CHANGES, {
      message: `At most ${MAX_INVENTORY_CHANGES} inventory changes.`,
    })
    .refine((list) => list.filter((s) => !s.kind.startsWith('inventory')).length <= 8, {
      message: 'At most 8 suggestions besides inventory changes.',
    })
    .describe(
      `Everything you propose for this record; empty when it needs nothing. Up to 8 tasks, comments, SOP edits, new SOPs and hours changes, plus one inventory suggestion for every supply the note or a file on it counts or reports delivered (up to ${MAX_INVENTORY_CHANGES}).`
    ),
});

export type SaveSuggestionsInput = z.infer<typeof saveSuggestionsInput>;

export const SAVE_SUGGESTIONS_DESCRIPTION =
  'Save your proposals for this record for an admin to review; nothing is applied until an admin approves it. Call exactly once, at the end, with every suggestion (or an empty list when the record needs nothing). On an error, fix the suggestion it names and call again with the whole list.';

export async function saveSuggestions(
  input: SaveSuggestionsInput,
  target: SuggestTarget,
  sessionId: string | null
) {
  const dryRun = process.env.AGENT_FORCE_DRY_RUN === '1' || !target.runId;
  const { status, body } = await postAgentApi('/api/agent/suggestions', {
    runId: target.runId,
    agentSessionId: sessionId,
    dryRun,
    suggestions: input.suggestions,
  });
  if (status >= 400) {
    // Logged as well as returned: a refusal the model can fix is routine, but
    // one it can't (the integrations app unreachable or behind Deployment
    // Protection) otherwise leaves no trace outside the session.
    console.error(
      `[suggester] save_suggestions for run ${target.runId ?? '(dry run)'} refused (HTTP ${status}): ${String(body.error ?? '')}`
    );
    return {
      saved: false,
      status,
      error: body.error ?? 'Unknown error',
      ...(typeof body.index === 'number' ? { suggestionIndex: body.index } : {}),
    };
  }
  return dryRun
    ? { saved: false, dryRun: true, valid: true, count: input.suggestions.length }
    : { saved: true, count: body.count ?? input.suggestions.length };
}
