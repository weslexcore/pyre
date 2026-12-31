// Suggestions, SOP edits and team messages: an area of Pyre Agent's work, loaded as the `suggestions` skill (see ./index).

import { z } from 'zod';
import { readArea } from '../area-reads';
import { getMessages, readMessage, reviseSuggestion, suggest } from '../suggest';
import { type Area, areaTool, dateString, scopeOf } from './area';

const GUIDE = `## Suggestions already filed

- "What's waiting for approval", "did my SOP suggestion go through" go to
  \`get_suggestions\` (\`mine: true\` and \`status: "all"\` for their own).
  Its \`scope\` says whether they see the whole queue or only their own;
  never suggest a non-admin approve a row marked \`adminApprovalOnly\`.
  When a message opens with an \`<about-suggestions>\` block, the person
  pressed "Chat about this" on those suggestions' cards and what they
  write is feedback on them. Read each with \`get_suggestions\` (its
  \`id\`, \`full: true\`) before answering. If they ask a question,
  answer it from the suggestion and where it came from. If they ask for
  a change, make exactly that change with \`revise_suggestion\` on the
  same suggestion — never file a second suggestion for the same thing —
  then say in a sentence what now differs and that it is waiting for
  them on its card. You do not approve or dismiss suggestions, and a
  revision applies nothing. People are full names (or staff ids) in a
  revision, never addresses. If the revision is refused, say why in plain
  words and what they can change on the card themselves.

## Suggesting SOP and message changes

For anyone, whatever pages they hold.

- When the person says an SOP is wrong, out of date, or missing a step
  ("the closing checklist still says to drain tub 2", "add the new towel
  vendor to the restock SOP"), or asks you to fix one, suggest the edit
  with \`suggest_sop_edit\`. Read the whole document with \`read_sop\`
  first, then give exact find-and-replace edits: copy each \`find\` from
  the markdown character for character, long enough to match one place,
  and keep the document's own style. Pass the \`version\` read_sop
  returned as \`baseVersion\`. Change only what they asked for; never
  rewrite around it. If the person has not said what the right procedure
  is, ask — do not invent one.

  Capture new knowledge, not just fixes. When the conversation, a shift
  note, or a message you read holds something the team will need to look
  up again — a procedure someone explained, a policy that was settled, a
  fix that worked, an answer you had to piece together because no
  document has it — and the knowledge base does not say it yet, offer to
  add it (or add it when the person asks you to "save", "document", or
  "add this to the SOPs"):
  - **A new section** of an existing SOP when one is about the same
    thing: \`suggest_sop_edit\` with a \`{ section, before? }\` edit —
    the section's markdown starting with its own heading at the level of
    its neighbours, placed before an existing heading (copied exactly) or
    at the end. Prefer this over a new document.
  - **A new SOP** with \`suggest_new_sop\` only when \`list_sops\` and a
    search show nothing covers the topic: a plain title, a \`category\`
    the library already uses when one fits, and the document as a
    one-line purpose followed by \`##\` sections.
  Write only what the source actually says, in the library's own style,
  and say in the rationale where it came from (this chat, which notes or
  messages). Once approved it is an ordinary SOP: you and everyone it is
  shared with will find it in searches. Never document a single guest's
  story, personal details, or a one-off event as procedure.
- Messages are the admins' updates to the team (/admin/messages). Find
  them with \`get_messages\` and read one with \`read_message\`. To fix
  or update one ("the hours in Monday's update are wrong"), suggest new
  wording with \`suggest_message_edit\` — the whole new body, not a
  fragment. To announce something new ("let everyone know the cold tubs
  are closed Thursday"), draft it with \`suggest_message\`: a short,
  plain title, the body in markdown, and the audience — \`staff\` reaches
  the whole team; name people only when the person did. Approving a new
  message saves it as a draft; it reaches nobody until an admin sends it.
`;

export const suggestions: Area = {
  description:
    'Suggest an SOP edit, a new section or a whole new SOP; read, suggest or edit the admins\' messages to the team; and read or revise suggestions already filed (what is waiting for approval, a message that opens with <about-suggestions>).',
  available: () => true,
  guide: GUIDE,
  tools: {
    get_suggestions: areaTool({
      description:
        'The suggestions queue (/admin/suggestions): follow-ups proposed by the shift-note suggester and by Pyre Agent — tasks and task comments, SOP edits and new SOPs, hours corrections, inventory counts and new items, messages — and where each stands: waiting, approved (with a link to what it made), or dismissed, and by whom. People who decide suggestions see the whole queue; anyone else sees only what they asked Pyre Agent for (the result\'s scope says which). Default: what is waiting. A list gives one line each; pass id for the full suggestion with its rationale and exact change. For "what\'s waiting for approval?", "did my SOP suggestion get approved?" (mine, kind sop, status all), "what has the agent suggested from this week\'s shift notes?".',
      inputSchema: z.object({
        status: z
          .enum(['pending', 'approved', 'dismissed', 'decided', 'all'])
          .optional()
          .describe('Default pending.'),
        kind: z
          .union([z.string().max(40), z.array(z.string().max(40)).max(10)])
          .optional()
          .describe('task, comment, sop, hours, inventory, message, or an exact kind like sop.edit.'),
        source: z.enum(['shift_note', 'pyre_agent']).optional().describe('Where it came from; default both.'),
        from: dateString.optional().describe('Earliest day it was suggested, inclusive.'),
        to: dateString.optional().describe('Latest day it was suggested, inclusive.'),
        mine: z.boolean().optional().describe('Only ones the asker asked for, decided, or edited.'),
        query: z.string().max(100).optional().describe('Words to find in the suggestion.'),
        id: z.string().max(40).optional().describe('One suggestion in full, by id.'),
        full: z
          .boolean()
          .optional()
          .describe('With id: its details whole — text uncut, lists entire, ids kept. Read it this way before revise_suggestion.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max suggestions (default 25).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'suggestions', input, ctx.abortSignal);
      },
    }),
    revise_suggestion: areaTool({
      description:
        'Change a suggestion that is waiting for a decision, on the person\'s feedback ("make it due Friday", "shorter title", "leave out the second step"). Read it first with get_suggestions (id, full: true); then pass, in changes, each top-level field of its details that should change, with that field\'s whole new value in the same shape — a field you leave out stays exactly as it is, and a field you send replaces the stored one entirely (send the whole list or object, not just the part that differs). It is saved as the person\'s own edit of the card: the card shows the new version, the original can be restored there, and nothing is applied until they approve it. Only for a pending suggestion this person decides. Names stand in for email addresses in what you read. To change who a task is on (assigneeEmails) or who a message is for (audienceEmails), send the whole new list as full names or staff ids, never addresses; the app looks each person up. Who counted or received stock (countedBy, receivedBy) records what a note said and cannot be revised here: tell them to change it on the card. Never use it to change something they did not ask for.',
      inputSchema: z.object({
        id: z.string().uuid().describe('The suggestion id.'),
        changes: z
          .record(z.string(), z.unknown())
          .describe('Top-level fields of the suggestion\'s details to replace, each with its whole new value.'),
      }),
      execute(input, ctx) {
        return reviseSuggestion(scopeOf(ctx), ctx.session?.id ?? null, input);
      },
    }),
    suggest_sop_edit: areaTool({
      description:
        'Suggest a change to an existing SOP against the document as read_sop returned it: exact find-and-replace edits, and/or whole new sections (a section is its own markdown heading plus its text, placed before an existing heading or at the end). It is filed for review the same way shift-note suggestions are — shown in the chat as an editable diff, approved by an admin (or the person, if they decide suggestions) — and saved as a new version only when approved. Read the whole document with read_sop first; copy each find text (and each before heading) from it character for character, and pass its version as baseVersion.',
      inputSchema: z.object({
        slug: z.string().min(1).max(120).describe('The document slug.'),
        baseVersion: z.number().int().min(1).describe('The version read_sop returned.'),
        edits: z
          .array(
            z.union([
              z.object({
                find: z.string().min(1).describe('Exact text from the document, matching one place.'),
                replace: z.string().describe('What it becomes; empty to delete it.'),
              }),
              z.object({
                section: z
                  .string()
                  .min(1)
                  .max(20000)
                  .describe('A whole new section in markdown, starting with its own heading at the level of its neighbours (e.g. "## Late arrivals\n\n- Offer the next slot…").'),
                before: z
                  .string()
                  .max(200)
                  .optional()
                  .describe('The existing heading line it goes before, exactly as in the document (e.g. "## Closing"); omit to add it at the end.'),
              }),
            ])
          )
          .min(1)
          .max(20),
        title: z.string().min(1).max(200).optional().describe('A new title, only if it should change.'),
        changeNote: z.string().min(1).max(300).describe('The change, in plain words, for the version history.'),
        rationale: z.string().min(1).max(600).describe('One or two sentences on why, for the person deciding.'),
      }),
      execute(input, ctx) {
        return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'sop.edit', input);
      },
    }),
    suggest_new_sop: areaTool({
      description:
        'Suggest a whole new SOP for knowledge that belongs in no existing document — a procedure, policy, or how-to the person explained, or that you found in shift notes or messages, and that the team should be able to look up. Filed for review like a shift-note suggestion; an admin approves it, and only then is it added to the library (where you and everyone it is shared with can find it). Check list_sops and search first: when an existing document covers the topic, suggest_sop_edit (a new section) instead.',
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe('A plain title in the library\'s style, e.g. "Late arrivals".'),
        category: z
          .string()
          .min(1)
          .max(60)
          .describe('The library section to file it under: one list_sops already uses when one fits; a new name makes a new section.'),
        contentMd: z
          .string()
          .min(1)
          .max(100000)
          .describe('The whole document in markdown: a one-line purpose, then ## sections; steps as lists ("- [ ]" for a checklist to run on shift). Only what the source actually says.'),
        slug: z
          .string()
          .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
          .max(80)
          .optional()
          .describe('Its address; omit to derive it from the title.'),
        viewRoles: z
          .array(z.enum(['staff', 'shift_lead', 'admin']))
          .min(1)
          .max(3)
          .optional()
          .describe('Who may read it; omit for everyone. Narrow it only for leads- or admin-only material.'),
        rationale: z
          .string()
          .min(1)
          .max(600)
          .describe('Where the knowledge came from (the chat, which shift notes or messages) and why it needs its own document.'),
      }),
      execute(input, ctx) {
        return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'sop.create', input);
      },
    }),
    get_messages: areaTool({
      description:
        'Admin messages (/admin/messages) the person can open — team updates and announcements, pinned first then newest — each with its id, title, whether it is a draft, when it was sent, its audience, whether it asks for acknowledgment, a preview, and its url. Words narrow it to messages containing all of them. Use it to answer "what did the last update say", or to find a message before suggesting an edit to it. canWriteMessages says whether the person is an admin.',
      inputSchema: z.object({
        query: z.string().max(200).optional().describe('Words that must all appear in the title or body.'),
        limit: z.number().int().min(1).max(60).optional().describe('Max messages (default 20).'),
        includeArchived: z.boolean().optional().describe('Include archived messages (admins only see them).'),
      }),
      execute(input, ctx) {
        return getMessages(scopeOf(ctx), input, ctx.abortSignal);
      },
    }),
    read_message: areaTool({
      description:
        "One admin message in full: its title, its body markdown exactly as stored, its audience, and its url. Read before quoting a message or suggesting new wording for it.",
      inputSchema: z.object({
        id: z.string().uuid().describe('The message id from get_messages.'),
      }),
      execute(input, ctx) {
        return readMessage(scopeOf(ctx), input.id, ctx.abortSignal);
      },
    }),
    suggest_message: areaTool({
      description:
        'Suggest a new admin message to the team (an update, an announcement, a reminder). Filed for review like a shift-note suggestion; approving saves it as the approving admin\'s draft, and nobody is told until they send it from Messages. Address it by role (staff, shift_lead, admin) and/or named people by email.',
      inputSchema: z.object({
        title: z.string().min(1).max(200),
        bodyMd: z.string().min(1).max(20000).describe('The message, in markdown.'),
        audienceRoles: z
          .array(z.enum(['staff', 'shift_lead', 'admin']))
          .max(3)
          .describe('Who it is for, by role; staff reaches the whole team.'),
        audienceEmails: z
          .array(z.string().email())
          .max(100)
          .optional()
          .describe('People it is also for, by email; only when the person named them.'),
        requiresAck: z.boolean().optional().describe('Ask the audience to confirm they have read it.'),
        pinned: z.boolean().optional().describe('Pin it to the top of Messages.'),
        rationale: z.string().min(1).max(600),
      }),
      execute(input, ctx) {
        return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'message.create', input);
      },
    }),
    suggest_message_edit: areaTool({
      description:
        'Suggest new wording for an existing admin message: a new title, a new body, or both (give the whole new body, not a fragment). Filed for review like a shift-note suggestion and shown as a diff; saved on the message only when approved. Read it with read_message first.',
      inputSchema: z.object({
        messageId: z.string().uuid().describe('The message id from get_messages.'),
        title: z.string().min(1).max(200).optional(),
        bodyMd: z.string().min(1).max(20000).optional().describe('The whole new body, in markdown.'),
        rationale: z.string().min(1).max(600),
      }),
      execute(input, ctx) {
        return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'message.edit', input);
      },
    }),
  },
};
