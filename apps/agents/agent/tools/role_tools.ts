// The model's tool set, resolved per session from its role (lib/role.ts):
// scheduler sessions get the drafting tools, knowledge sessions (Pyre Agent)
// get the read-only knowledge-base tools plus the goals-and-boards and
// inventory reads and propose_* tools — which only store a proposal the
// person applies from the chat (lib/knowledge/boards.ts) — the granular
// schedule reads (requests, availability, duties, timesheet, change log;
// lib/knowledge/schedule-reads.ts), the schedule-draft tools for schedule
// managers (which start a separate scheduler session to do
// the drafting, and only propose confirmations; lib/knowledge/schedule-drafts.ts),
// the proposals that change the live schedule (crews and duties, decisions on
// requests, time off and preferences; lib/knowledge/schedule-edits.ts),
// and the
// suggest_* tools, which file an SOP or message change in the shift-note
// suggestion pipeline for an admin to approve (lib/knowledge/suggest.ts), and,
// while the admins have web access on, a web search and a page reader
// (lib/knowledge/web.ts; eve's own web tools stay off, since a static tool
// file would reach every role), and list_pages and open_page, which show the
// person a page of the dashboard they hold: the tool only asks, and the chat
// they are in does the opening (lib/knowledge/pages.ts) — suggester
// sessions get their record's context plus save_suggestions, and none sees
// another's. Keeping every set
// dynamic (rather than authoring the scheduler's statically) is what keeps
// the write paths — save_proposal and save_suggestions — out of reach of a
// staff member's question, and of each other's role.
//
// Each execute re-derives the scope from the session's auth rather than
// closing over it, so the tools behave the same on replay as on the first
// step. Every entry is wrapped in defineTool with an inline execute, as the
// dynamic-tools contract requires.
//
// The read-only knowledge tools that call the integrations app pass
// ctx.abortSignal, which aborts when the person presses Stop in the chat, so
// a slow read does not hold up the cancel. Tools that change something
// (propose_*, suggest_*, send_email, send_push, draft_schedule, revise_schedule_draft)
// do not: they finish, so a stopped turn never leaves one half-done.
//
// The defineTool calls must sit lexically inside a block-bodied handler:
// eve's bundler transform only hoists executes it finds by walking the
// handler's own body, and it skips expression-bodied arrows. Tools built in a
// module-level helper still work on the first step, but their executes are
// registered only in that function instance's memory, so a replay in a fresh
// invocation (a later step, or a redelivery after a timeout) drops them with
// "references step function ... which is not registered".
//
// Resolve on turn.started, not session.started: session-level tools are
// stored once when the session opens and replayed as-is on every later turn,
// so a session opened on an older build keeps that build's step names
// forever. Re-resolving each turn stores fresh names from the running
// deployment, which lets a follow-up (a draft refinement) work even in a
// session that started before a deploy. The role is fixed for the session,
// so every turn resolves the same set.

import { defineDynamic, defineTool } from 'eve/tools';
import { loadSkill } from 'eve/tools/load_skill';
import { webFetch } from 'eve/tools/web_fetch';
import { z } from 'zod';
import { useTool } from '../lib/knowledge/areas';
import { dateString, repeatRule, scopeOf } from '../lib/knowledge/areas/area';
import { readArea } from '../lib/knowledge/area-reads';
import { lookModelOutput } from '../lib/media/look';
import { lookAtMediaAsPerson, lookAtNoteAttachment, MEDIA_SOURCES } from '../lib/media/open';
import {
  createArtifact,
  listArtifacts,
  readArtifact,
  readArtifactData,
  updateArtifact,
} from '../lib/knowledge/artifacts';
import {
  callPyre,
  findCards,
  getGoalsAndBoards,
  propose,
  readBoard,
} from '../lib/knowledge/boards';
import { getInventory } from '../lib/knowledge/inventory';
import { getShiftNotes, getWaterLog, readIncident } from '../lib/knowledge/logs';
import { listPages, openPage } from '../lib/knowledge/pages';
import { getShifts } from '../lib/knowledge/schedule';
import { KNOWLEDGE_SOURCES, searchKnowledge } from '../lib/knowledge/search';
import { readSop, sopTableOfContents } from '../lib/knowledge/sops';
import { type FetchedPage, readWebPage, searchWeb, webOffError } from '../lib/knowledge/web';
import { readPublicPdf } from '../lib/knowledge/web-pdf';
import { askedUrls, sessionKnownUrls } from '../lib/knowledge/web-state';
import { cardMentionOf, emailRunOf, resolveRole, routineRunOf, suggestTargetOf } from '../lib/role';
import { getWeekContextTool } from '../lib/scheduler/get-week-context';
import { saveProposalTool } from '../lib/scheduler/save-proposal';
import { searchOpenCards } from '../lib/suggester/cards';
import { getSuggestionContext } from '../lib/suggester/context';
import { findInventoryItems } from '../lib/suggester/inventory';
import {
  SAVE_SUGGESTIONS_DESCRIPTION,
  saveSuggestions,
  saveSuggestionsInput,
} from '../lib/suggester/save-suggestions';
import { findShiftAssignments } from '../lib/suggester/shifts';
import { readSopForEdit, suggesterSopContents } from '../lib/suggester/sops';

/**
 * A reminder on a card: it goes off once, at a moment, to the person asking
 * (or the people named), as a notification (inbox + push) and/or an email.
 */
const reminderInput = z
  .object({
    in: z
      .object({
        amount: z.number().positive().max(1000),
        unit: z.enum(['minute', 'hour', 'day', 'week']),
      })
      .optional()
      .describe(
        'Relative: "in one hour" is { amount: 1, unit: "hour" }. Counted from when the proposal is applied.'
      ),
    at: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, 'YYYY-MM-DDTHH:MM')
      .optional()
      .describe(
        'Absolute, on the Eastern wall clock: "tomorrow" with no time given is tomorrow at 09:00.'
      ),
    channels: z
      .array(z.enum(['notification', 'email']))
      .min(1)
      .max(2)
      .optional()
      .describe(
        'notification = their inbox and a push to their devices (the default); email = an email. Both when they ask for both.'
      ),
    to: z
      .array(z.string().max(120))
      .max(10)
      .optional()
      .describe(
        'Who to remind, by name. Leave out to remind only the person asking ("remind me").'
      ),
  })
  .describe(
    'A reminder: give exactly one of `in` or `at`. It goes off once at that moment and links the card.'
  );

export default defineDynamic({
  events: {
    'turn.started': (_event, ctx) => {
      const { role } = resolveRole(ctx.session.auth);
      if (role === 'suggester') {
        return {
          get_suggestion_context: defineTool({
            description:
              'The record you are suggesting follow-up work for (a shift note: its text, date, author and status, the photos, videos and documents attached to it (attachments, each with an attachmentId to open with look_at_attachment), plus the replies in its thread, oldest first, each with its replyId, author and whether they are an admin), what the classifier found in it, the suggestions already made for it and what the admins did with each, the default board, every board you can file work on with its open columns and fields, and the inventory: every active item with its itemId, category, location and stock on record (unless the list is too long, when it says to use find_inventory_items). Call this first.',
            inputSchema: z.object({}),
            execute(_input, ctx) {
              return getSuggestionContext(suggestTargetOf(ctx).source);
            },
          }),
          look_at_attachment: defineTool({
            description:
              "Look at one file attached to the shift note (its attachments in get_suggestion_context): a photo comes to you as the image itself, a video or a phone photo you cannot open as a description written by a vision model that watched it (what is seen, said and heard), a PDF as its text. Look at every attachment before deciding what to suggest: the photo of the leak, the error code on the display, the empty shelf, the filled-in count sheet or towel log can be the whole point of the note.",
            inputSchema: z.object({
              attachmentId: z.string().uuid().describe('An attachmentId from get_suggestion_context.'),
              question: z
                .string()
                .max(300)
                .optional()
                .describe('For a video, or a photo that comes as a description: what to pay attention to, e.g. "what does the heater display say?" or "copy out every row from Laundry down".'),
            }),
            execute(input, ctx) {
              return lookAtNoteAttachment(suggestTargetOf(ctx).source.id, input, ctx.abortSignal);
            },
            toModelOutput(output) {
              return lookModelOutput(output);
            },
          }),
          search_open_cards: defineTool({
            description:
              'Open cards (not done or dropped) whose title or notes match the key words, best matches first, across every board or one. Search before proposing any new card; when one already covers the work, propose a board_card.comment on it instead.',
            inputSchema: z.object({
              query: z
                .string()
                .min(3)
                .max(200)
                .describe('Key words for the work, e.g. "sauna 2 heater" or "towels restock".'),
              board: z.string().max(60).optional().describe('Limit to one board, by slug.'),
            }),
            execute(input, ctx) {
              suggestTargetOf(ctx);
              return searchOpenCards(input);
            },
          }),
          list_sops: defineTool({
            description:
              'The SOP library as a table of contents: every document with its slug, category, last-updated date and section headings. Use it to find the document a note says is wrong or out of date.',
            inputSchema: z.object({}),
            execute(_input, ctx) {
              suggestTargetOf(ctx);
              return suggesterSopContents();
            },
          }),
          read_sop_for_edit: defineTool({
            description:
              "One SOP's full markdown, exactly as stored, and its current version. Read before proposing an sop.edit: copy each edit's find text (and each new section's before heading) from here character for character, and pass version as baseVersion.",
            inputSchema: z.object({
              slug: z.string().min(1).max(120).describe('The document slug from list_sops.'),
            }),
            execute(input, ctx) {
              suggestTargetOf(ctx);
              return readSopForEdit(input.slug);
            },
          }),
          find_shift_assignments: defineTool({
            description:
              "The live shifts on one day and who worked each: every person's assignmentId, name, email and scheduled hours. Use it when a note says someone worked other hours than scheduled (stayed late, came in early, left early), to find the assignments to re-time.",
            inputSchema: z.object({
              date: z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .describe("YYYY-MM-DD; usually the note's date."),
            }),
            execute(input, ctx) {
              suggestTargetOf(ctx);
              return findShiftAssignments(input.date);
            },
          }),
          find_inventory_items: defineTool({
            description:
              'Inventory items whose name, category, location or vendor match the key words, best matches first, each with its itemId, stock on record, re-order level and last count. Only needed when get_suggestion_context says the inventory is too long to list in full; otherwise match against the list there.',
            inputSchema: z.object({
              query: z
                .string()
                .min(3)
                .max(120)
                .describe('What the note calls it, e.g. "trash bags" or "eucalyptus oil".'),
            }),
            execute(input, ctx) {
              suggestTargetOf(ctx);
              return findInventoryItems(input);
            },
          }),
          save_suggestions: defineTool({
            description: SAVE_SUGGESTIONS_DESCRIPTION,
            inputSchema: saveSuggestionsInput,
            execute(input, ctx) {
              return saveSuggestions(input, suggestTargetOf(ctx), ctx.session?.id ?? null);
            },
          }),
        };
      }
      if (role === 'scheduler') {
        return {
          get_week_context: defineTool({
            description: getWeekContextTool.description,
            inputSchema: getWeekContextTool.inputSchema,
            execute(input, ctx) {
              return getWeekContextTool.execute(input, ctx);
            },
          }),
          save_proposal: defineTool({
            description: saveProposalTool.description,
            inputSchema: saveProposalTool.inputSchema,
            execute(input, ctx) {
              return saveProposalTool.execute(input, ctx);
            },
          }),
        };
      }
      return {
        search_knowledge_base: defineTool({
          description:
            'Ranked full-text search across the staff knowledge base: the SOP library (procedures, policies, health and science guide, customer FAQ, tutorials), shift notes, incident report narratives, and cold tub water log notes — limited to what the asking staff member may read. Returns snippets with [[matched words]] and a dashboard url per hit (SOP hits carry a #section anchor). Call this first for every question; search again with other wording when results are thin.',
          inputSchema: z.object({
            query: z
              .string()
              .min(2)
              .max(200)
              .describe(
                'Key terms of the question, websearch syntax: plain words must all match, "quoted phrases" match exactly, OR between alternatives, -word excludes.'
              ),
            sources: z
              .array(z.enum(KNOWLEDGE_SOURCES))
              .optional()
              .describe('Restrict to some sources; defaults to all the staff member may read.'),
            limit: z.number().int().min(1).max(20).optional().describe('Max hits (default 8).'),
          }),
          execute(input, ctx) {
            return searchKnowledge(scopeOf(ctx), input);
          },
        }),
        list_sops: defineTool({
          description:
            'The SOP library as a table of contents — every document the staff member may read, with category, slug, last-updated date, url, and section headings with anchors. Use it to browse when search misses, or to find the right document for a broad question.',
          inputSchema: z.object({}),
          execute(_input, ctx) {
            return sopTableOfContents(scopeOf(ctx));
          },
        }),
        read_sop: defineTool({
          description:
            'Read one SOP by slug: the full markdown, or a single section (by anchor or heading text) with its subsections. Returns the document url (anchored when a section was requested) to cite. Read before quoting a procedure, number, or health claim.',
          inputSchema: z.object({
            slug: z.string().min(1).max(120).describe('The document slug from search or list_sops.'),
            section: z
              .string()
              .max(200)
              .optional()
              .describe('A section anchor (e.g. "quick-reference") or heading text; omit for the whole document.'),
          }),
          execute(input, ctx) {
            return readSop(scopeOf(ctx), input.slug, input.section);
          },
        }),
        get_water_log: defineTool({
          description:
            'Recent entries from the cold tub water log (/admin/water): test readings (TA, pH, chlorine, salt), shock and refill entries, chemical doses, and notes, newest first. For questions like "when was the left tub last shocked" or "what was the chlorine yesterday". Available only when the staff member holds the water log page.',
          inputSchema: z.object({
            tub: z
              .string()
              .min(1)
              .max(40)
              .optional()
              .describe('One plunge, by name (e.g. "Left"); omit for all of them.'),
            days: z.number().int().min(1).max(365).optional().describe('Look-back window (default 30).'),
            limit: z.number().int().min(1).max(100).optional().describe('Max entries (default 20).'),
          }),
          execute(input, ctx) {
            return getWaterLog(scopeOf(ctx), input);
          },
        }),
        get_shift_notes: defineTool({
          description:
            'Shift notes (/admin/shift-notes) in a date window, newest shift first: the running log staff add to as things come up on shift — feedback, issues, handoffs, and anything worth passing along. Admins read every note; everyone else reads the notes shared with the team plus their own admin-only ones. A note with photos, video or documents lists them in attachments, each with a mediaId to open with look_at_media (source shift_notes).',
          inputSchema: z.object({
            from: dateString.optional().describe('Earliest shift date, inclusive.'),
            to: dateString.optional().describe('Latest shift date, inclusive.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max notes (default 20).'),
          }),
          execute(input, ctx) {
            return getShiftNotes(scopeOf(ctx), input);
          },
        }),
        get_shifts: defineTool({
          description:
            'The staff schedule (/admin/schedule) for a date window: shifts with date, times, and the crew on each (names, roles, hours, and any note left for that person on the shift), plus the asking staff member\'s own hours by week, their pending shift requests, and open sub requests anyone may claim. Default is their own shifts over the next four weeks; pass an earlier window for past shifts ("how many hours did I work last week"), and who: "everyone" for the whole board ("who is on Saturday", "are there open shifts"). Times are Eastern. Available only when the staff member holds the Schedule page.',
          inputSchema: z.object({
            from: dateString.optional().describe('Earliest shift date, inclusive (default today).'),
            to: dateString
              .optional()
              .describe('Latest shift date, inclusive (default four weeks after from; at most a year).'),
            who: z
              .enum(['me', 'everyone'])
              .optional()
              .describe('"me" (default): only shifts the staff member is on. "everyone": every shift in the window.'),
            limit: z.number().int().min(1).max(200).optional().describe('Max shifts (default 50).'),
          }),
          execute(input, ctx) {
            return getShifts(scopeOf(ctx), input);
          },
        }),
        list_pages: defineTool({
          description:
            'The pages of the dashboard this person holds: each with its url, title, where it lives, what it is for, and, for pages whose address can point at one view or one thing (the schedule on a given week or shift, one shift note, one task, one inventory item), how to write it. Use it to find the page for open_page when no other tool returned a url for what they asked to see, and to answer "where do I ...".',
          inputSchema: z.object({}),
          execute(_input, ctx) {
            return listPages(scopeOf(ctx), ctx.abortSignal);
          },
        }),
        open_page: defineTool({
          description:
            'Open a page of the dashboard on the person\'s screen, with the chat beside it: for "show me ...", "take me to ...", "open ...", "pull up ...". Pass the url another tool returned for the thing itself (a shift, a shift note, a task, a goal, a board, an SOP section, an inventory item or order, an artifact from list_artifacts, a routine from list_routines: each opens on that very thing) or one from list_pages, with a view when the page takes one (the schedule on next week: /admin/schedule?view=week&date=<that Monday>). To point at something on the page that has no url of its own (a step of an SOP, a person\'s row on the timesheet, a section heading), pass highlight: the page scrolls to those words and highlights them, and the url that comes back carries them, so link that. Only pages they hold open; anything else comes back as an error to pass on. It opens the page and nothing more: you cannot see it, so read what they asked about with the other tools and say it in the chat too. One page per answer, and only when the person asked to see something.',
          inputSchema: z.object({
            url: z
              .string()
              .min(1)
              .max(600)
              .describe('A dashboard address: a url from another tool or from list_pages, e.g. /admin/schedule?view=week&date=2026-12-21.'),
            highlight: z
              .string()
              .min(2)
              .max(200)
              .optional()
              .describe('A few words exactly as the page shows them, from one line (a name, a heading, a phrase from the step), to scroll to and highlight. Plain words: no markdown marks.'),
          }),
          execute(input, ctx) {
            const auth = ctx.session?.auth;
            const watched = !routineRunOf(auth) && !cardMentionOf(auth) && !emailRunOf(auth);
            return openPage(scopeOf(ctx), input, watched, ctx.abortSignal);
          },
        }),
        // eve's own load_skill, offered here and not as a static tool file so
        // that only this role has it (as with every other tool).
        load_skill: defineTool({
          description:
            'Load the full instructions of one skill from the Available skills list, before doing the work it describes. Once in a conversation is enough while its text is still there.',
          inputSchema: z.object({
            skill: z.string().min(1).max(60).describe('The name of the skill, e.g. "artifacts".'),
          }),
          execute(input, ctx) {
            return loadSkill.execute(input, ctx);
          },
        }),
        use_tool: defineTool({
          description:
            "Run one of the tools that come with a skill (the names after Tools: in the Available skills list). They are not in your own tool list, so this is the only way to call them. Load the skill with load_skill first: it has the rules for the work and each tool's input. Several can run side by side.",
          inputSchema: z.object({
            tool: z.string().min(1).max(60).describe('The tool, by name, e.g. "get_timesheet".'),
            input: z
              .record(z.string(), z.unknown())
              .optional()
              .describe('Its input, as an object that fits the schema in the skill. Leave out when it takes none.'),
          }),
          execute(input, ctx) {
            return useTool(input, ctx);
          },
        }),
        create_artifact: defineTool({
          description:
            'Build an artifact: a page of HTML, CSS and JavaScript drawn in the chat under your answer, for what markdown cannot carry. A dashboard with live numbers and charts, a formatted document or plan, a tracker, a calculator. The person can keep it, open it beside any page or as a full page, and share it with colleagues. Use it when they ask for a dashboard, a document, a report, a plan or "something I can come back to", not for an ordinary answer. How to write the page is in the artifacts skill: load it with load_skill first, unless its text is already in this conversation. The page has no network and its own data calls, so one written without the skill does not work.',
          inputSchema: z.object({
            title: z.string().min(1).max(120).describe('Its name, plain: "Weekly business overview".'),
            kind: z
              .enum(['dashboard', 'document', 'page'])
              .describe('dashboard: numbers that update; document: something to read (a plan, a report); page: anything else.'),
            html: z.string().min(1).max(300000).describe('The body of the page, as the artifacts skill describes.'),
            save: z
              .boolean()
              .optional()
              .describe('Keep it in their artifacts straight away. Only when they asked to keep or save it, or nobody is watching (a scheduled request).'),
          }),
          execute(input, ctx) {
            return createArtifact(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        update_artifact: defineTool({
          description:
            'Change an artifact this person owns: exact find-and-replace edits to its page (preferred: each find is text copied from read_artifact that matches one place), or html to replace the whole page, and/or a new title. save: true keeps it when they ask. Every open copy redraws, for the people it is shared with too. Load the artifacts skill first unless its text is already in this conversation. Read the page with read_artifact first unless you wrote it earlier in this conversation and have not changed it since.',
          inputSchema: z.object({
            id: z.string().uuid().describe('The artifact id from create_artifact or list_artifacts.'),
            edits: z
              .array(
                z.object({
                  find: z.string().min(1).describe('Exact text from the page, matching one place.'),
                  replace: z.string().describe('What it becomes; empty to delete it.'),
                })
              )
              .min(1)
              .max(40)
              .optional(),
            html: z.string().min(1).max(300000).optional().describe('The whole new page, instead of edits.'),
            title: z.string().min(1).max(120).optional(),
            kind: z.enum(['dashboard', 'document', 'page']).optional(),
            save: z.literal(true).optional().describe('Keep it in their artifacts.'),
          }),
          execute(input, ctx) {
            if (input.edits && input.html) {
              return { error: 'Give edits or html, not both.' };
            }
            return updateArtifact(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        read_artifact: defineTool({
          description:
            "One artifact's page exactly as stored, with its title, version, url and whether this person may change it (canChange). Read before editing one, or to answer a question about one they opened.",
          inputSchema: z.object({
            id: z.string().uuid().describe('The artifact id.'),
          }),
          execute(input, ctx) {
            return readArtifact(scopeOf(ctx), input.id, ctx.abortSignal);
          },
        }),
        list_artifacts: defineTool({
          description:
            'The artifacts this person owns (the ones they kept, and any made in this conversation), newest change first, each with its id, title, kind and url, plus the ones other people shared with them. For "open my staffing dashboard", "update the marketing plan", "what have you built for me".',
          inputSchema: z.object({}),
          execute(_input, ctx) {
            return listArtifacts(scopeOf(ctx), ctx.session?.id ?? null, ctx.abortSignal);
          },
        }),
        list_routines: defineTool({
          description:
            'This person\'s own routines (requests saved for Pyre Agent to run on a schedule, or only when they press Run now), each with its id, title, schedule, whether it is paused, its next run and url. For "open my Monday summary routine", "what routines do I have". Open one for them with open_page and its url.',
          inputSchema: z.object({}),
          execute(_input, ctx) {
            return callPyre(scopeOf(ctx), null, 'routines', {}, ctx.abortSignal);
          },
        }),
        read_artifact_data: defineTool({
          description:
            'Make one read exactly as an artifact page would with pyre.read(source, input), as this person: the real result, in the shape the page will receive. Call it before writing a page against a source, so the script uses field names that exist. Sources are listed in the artifacts skill.',
          inputSchema: z.object({
            source: z.string().min(1).max(60).describe('The source name, e.g. business_overview or schedule_timesheet.'),
            input: z.record(z.string(), z.unknown()).optional().describe('The input the page will pass.'),
          }),
          execute(input, ctx) {
            return readArtifactData(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_my_notifications: defineTool({
          description:
            "The asker's own dashboard inbox (/admin/notifications): the unread count, totals by kind, and the live notifications — mentions, admin messages, replies, schedule changes, sub requests, SOP edits, goal activity, shift-note replies — unread first, each with who caused it, when, and a link. Only ever the asker's own; reading marks nothing read. For \"what do I need to look at?\", \"anything unread?\", \"did anyone mention me?\", \"any schedule changes for me this week?\".",
          inputSchema: z.object({
            state: z.enum(['all', 'unread', 'read']).optional().describe('Default all (unread first).'),
            kind: z
              .union([z.string().max(40), z.array(z.string().max(40)).max(20)])
              .optional()
              .describe('One kind or several: mentions, messages, replies, schedule, sub, sop, goals, shift notes, suggestions, inventory, routines.'),
            from: dateString.optional().describe('Earliest day (Eastern), inclusive.'),
            to: dateString.optional().describe('Latest day (Eastern), inclusive.'),
            query: z.string().max(80).optional().describe('Words that must appear in the notification.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max notifications (default 20).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'my_notifications', input, ctx.abortSignal);
          },
        }),
        find_photos: defineTool({
          description:
            "Find photos in Pyre's own records to show in an answer: the SOP library's images, photos on shift notes, on lost and found items, and on tasks (a card's files and its comments'). Newest first. Each comes with embed, finished markdown: copy it exactly into the answer or a comment and the photo is shown there, and a mediaId: to see what is in a photo, open it with look_at_media. For \"show me a photo of the breaker panel\", \"what does that bottle look like\", \"the pictures from last night's notes\". Incident report photos are never returned.",
          inputSchema: z.object({
            source: z
              .enum(['sops', 'shift_notes', 'lost_found', 'tasks'])
              .optional()
              .describe('Only photos from here; every source this person holds when omitted.'),
            query: z
              .string()
              .max(100)
              .optional()
              .describe('Words in the image title, the note, the item or the task it is on.'),
            id: z
              .string()
              .uuid()
              .optional()
              .describe('Only the photos of one shift note, lost and found item or task, by its id. Needs source.'),
            from: dateString.optional().describe('Earliest date the photo was added, inclusive.'),
            to: dateString.optional().describe('Latest date the photo was added, inclusive.'),
            limit: z.number().int().min(1).max(24).optional().describe('Max photos (default 8).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'photos', input, ctx.abortSignal);
          },
        }),
        look_at_media: defineTool({
          description:
            "See what is in one of Pyre's stored files: a photo, video or document on a shift note, a task, a lost and found item, or in the SOP library. Give its mediaId and source, from find_photos (photos) or a shift note's attachments (get_shift_notes, source shift_notes). A photo comes to you as the image itself; a video, or a phone photo you cannot open, comes as a description a vision model wrote while watching it (what is seen, said and heard); a PDF comes as its text. Only files this person may see. For \"what's wrong with the heater in last night's note?\", \"what does the lost bottle look like?\", \"what does the video on the task show?\". Look only when the file matters to the question.",
          inputSchema: z.object({
            source: z.enum(MEDIA_SOURCES).describe('Where the file is: shift_notes, tasks, lost_found or sops.'),
            mediaId: z.string().uuid().describe('The mediaId from find_photos or a shift note\'s attachments.'),
            question: z
              .string()
              .max(300)
              .optional()
              .describe('For a video: what to pay attention to, e.g. "is water coming from the valve?".'),
          }),
          execute(input, ctx) {
            return lookAtMediaAsPerson(scopeOf(ctx), input, ctx.abortSignal);
          },
          toModelOutput(output) {
            return lookModelOutput(output);
          },
        }),
        search_web: defineTool({
          description:
            "Search the public web. Returns up to 8 results, each with its title, url, publication date when known, excerpts, and photos from the page (images) when it has any. For what Pyre's own records cannot hold: a manufacturer's manual or error code, a regulation, a vendor's price or hours, how to do something in an outside tool, current research. Never for how Pyre does things (that is search_knowledge_base), and never with a name, email, phone number or anything else from Pyre's records in the query. Excerpts are leads: open a result with read_web_page before relying on it. Available only while web access is on.",
          inputSchema: z.object({
            query: z
              .string()
              .min(3)
              .max(300)
              .describe(
                'What to look for, in plain words, e.g. "Harvia Cilindro heater error E2" or "Massachusetts public bathing water chlorine limits".'
              ),
            domains: z
              .array(z.string().min(3).max(100))
              .max(5)
              .optional()
              .describe('Only results from these sites, e.g. ["harvia.com"].'),
            newerThanDays: z
              .number()
              .int()
              .min(1)
              .max(3650)
              .optional()
              .describe('Only pages published in the last this many days.'),
          }),
          execute(input, ctx) {
            if (!scopeOf(ctx).web) return { error: webOffError(scopeOf(ctx)) };
            return searchWeb(
              input,
              sessionKnownUrls(ctx.session?.id ?? null),
              undefined,
              ctx.abortSignal
            );
          },
        }),
        read_web_page: defineTool({
          description:
            'Read one page or document on the public web: a web page as markdown, or the text of a PDF (a manual, a regulation, a price list). Opens only a link the person wrote in the conversation, a link search_web returned, or a link on a page already read, copied exactly; any other address is refused, so find the page with search_web first. Long PDFs come in parts: when the result has nextPage, call again with fromPage to continue. Photos on the page come back as images, each with an embed to copy into the answer; a link straight to a photo returns just that. It cannot sign in, fill in forms, or read what is in images, scans, Word or Excel files. Available only while web access is on.',
          inputSchema: z.object({
            url: z.string().min(12).max(2000).describe('The full https:// address, copied exactly.'),
            fromPage: z
              .number()
              .int()
              .min(1)
              .max(5000)
              .optional()
              .describe('PDFs only: the page to start from (the nextPage of the previous part).'),
          }),
          execute(input, ctx) {
            if (!scopeOf(ctx).web) return { error: webOffError(scopeOf(ctx)) };
            const sessionId = ctx.session?.id ?? null;
            return readWebPage(input, {
              known: sessionKnownUrls(sessionId),
              asked: () => askedUrls(sessionId),
              // eve's own fetcher: https only, public addresses only, redirects
              // checked hop by hop. It resolves to the page, never a stream.
              page: async (url) =>
                (await webFetch.execute({ url, format: 'markdown' }, ctx)) as FetchedPage,
              pdf: (url, fromPage) => readPublicPdf(url, fromPage, ctx.abortSignal),
            });
          },
        }),
        read_incident: defineTool({
          description:
            'One incident report by reference (INC-YYYY-NNNN): what happened, the response, conditions, follow-up, and resolution. Never includes the people involved or their contact details. Available for reports the staff member may read (all with incidents:manage, otherwise only ones they filed).',
          inputSchema: z.object({
            reference: z.string().regex(/^INC-\d{4}-\d{4}$/i, 'INC-YYYY-NNNN'),
          }),
          execute(input, ctx) {
            return readIncident(scopeOf(ctx), input.reference);
          },
        }),
        get_goals_and_boards: defineTool({
          description:
            "Every goal the person can see, open ones first, with where each stands: status, owner, target date and days left, pace (ahead, on track, behind, overdue), task tally (open, done, dropped, % done), and each KPI with its id, start, target, current value and when it was measured. Plus every board they can open, with its slug, goal, and open/total card counts, and whether they may create boards (canManageBoards). Call this first for any status update or planning question. Available only when the person holds the Boards tool or a board.",
          inputSchema: z.object({}),
          execute(_input, ctx) {
            return getGoalsAndBoards(scopeOf(ctx), ctx.abortSignal);
          },
        }),
        read_board: defineTool({
          description:
            'One board in full: its goal and KPIs, its columns (key, label, and kind: open, done, or dropped), its custom fields, and its cards — every open card plus what finished in the last 30 days — each with id, column, assignees, due date, overdue flag, what it is waiting on, a notes preview, and its url.',
          inputSchema: z.object({
            slug: z.string().min(1).max(60).describe('The board slug from get_goals_and_boards.'),
          }),
          execute(input, ctx) {
            return readBoard(scopeOf(ctx), input.slug, ctx.abortSignal);
          },
        }),
        find_cards: defineTool({
          description:
            'Search cards (tasks, leads) across every board the person can open. Open cards by default, overdue and soonest due first. Use for "what is on my plate", "what is overdue", "who is on the towel order", or to find a card before proposing a change to it.',
          inputSchema: z.object({
            query: z.string().max(200).optional().describe('Words that must all appear on the card.'),
            board: z.string().max(60).optional().describe('Limit to one board, by slug.'),
            assignee: z
              .string()
              .max(120)
              .optional()
              .describe('"me" for the person asking, or part of someone\'s name or email.'),
            state: z.enum(['open', 'finished', 'all']).optional().describe('Default open.'),
            dueBy: dateString.optional().describe('Only cards due on or before this date.'),
            overdue: z.boolean().optional().describe('Only open cards past their due date.'),
            limit: z.number().int().min(1).max(80).optional().describe('Max cards (default 30).'),
          }),
          execute(input, ctx) {
            return findCards(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        propose_card: defineTool({
          description:
            'Propose a new card (task) on an existing board — one-off, or recurring with `repeat` (weekly restock, monthly deep clean), optionally with a `reminder` ("remind me in an hour to call Laurent"). It is shown to the person with Apply and Dismiss; nothing is created until they apply it. Name the board by slug, the column by key or label (omit for the first open column), people by name or email.',
          inputSchema: z.object({
            board: z.string().min(1).max(60).describe('Board slug.'),
            title: z.string().min(1).max(200),
            notes: z
              .string()
              .max(4000)
              .optional()
              .describe('Markdown: what done looks like, context, links.'),
            column: z.string().max(60).optional(),
            dueDate: dateString.optional(),
            repeat: repeatRule.optional(),
            reminder: reminderInput.optional(),
            assignees: z.array(z.string().max(120)).max(10).optional(),
            rationale: z
              .string()
              .max(600)
              .describe('One or two sentences on why, for the person deciding.'),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board_card.create', input);
          },
        }),
        propose_card_update: defineTool({
          description:
            'Propose a change to an existing card: move it to another column (including a done or dropped one), set or clear its due date, make it recurring or change or stop its repeat, set, move or clear its reminder, put it on different people, rename it, or replace its notes. Only the fields given change. Applied only when the person presses Apply.',
          inputSchema: z.object({
            cardId: z.string().uuid().describe('The card id from find_cards or read_board.'),
            column: z.string().max(60).optional().describe('Column key or label on the same board.'),
            dueDate: dateString.nullable().optional().describe('null clears it.'),
            repeat: repeatRule
              .nullable()
              .optional()
              .describe('Make it recurring, change how often, or null to stop it repeating.'),
            reminder: reminderInput
              .nullable()
              .optional()
              .describe(
                'Set the card\'s reminder, or null to clear it. A card holds one: this replaces a reminder still to come, whoever it is for.'
              ),
            assignees: z
              .array(z.string().max(120))
              .max(10)
              .optional()
              .describe('The full new list; [] unassigns everyone.'),
            title: z.string().min(1).max(200).optional(),
            notes: z.string().max(4000).optional().describe('Replaces the notes entirely.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board_card.update', input);
          },
        }),
        propose_comment: defineTool({
          description:
            'Propose a comment on a card — a status note, a question for whoever is on it, a summary of what was decided here. Posted as the person, only when they press Apply.',
          inputSchema: z.object({
            cardId: z.string().uuid(),
            note: z.string().min(1).max(4000),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board_card.comment', input);
          },
        }),
        propose_memory: defineTool({
          description:
            'Propose remembering something about the person you are talking with: how they like answers, their role and usual shifts, what they look after, or anything they ask you to remember. One fact per memory, as a plain sentence about them. Check "What you remember about this person" first: to change one that is there, use propose_memory_update. Never passwords, codes, health or contact details. Kept only when they press Apply (or at once with their auto-approve); from then on it is in your instructions on every message they send.',
          inputSchema: z.object({
            content: z
              .string()
              .min(1)
              .max(500)
              .describe('The memory, e.g. "Prefers answers as short bullet lists".'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'memory.create', input);
          },
        }),
        propose_memory_update: defineTool({
          description:
            'Propose rewriting one of the memories listed under "What you remember about this person", when something they say refines or contradicts it. Give the whole new text. Applied only when they press Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            id: z.string().uuid().describe('The memory id from your instructions.'),
            content: z.string().min(1).max(500).describe('The whole memory as it should read.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'memory.update', input);
          },
        }),
        propose_forget_memory: defineTool({
          description:
            'Propose forgetting one of the memories listed under "What you remember about this person": when they ask you to forget it, or say it is no longer true. Applied only when they press Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            id: z.string().uuid().describe('The memory id from your instructions.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'memory.delete', input);
          },
        }),
        get_inventory: defineTool({
          description:
            'The inventory (/admin/inventory): every supply the studio tracks, with its id, category, location, stock on hand, re-order level, whether it is low or due for a count, how fast it goes and when it runs out (when there is enough history), who last counted it and when (and the shift note the count came from, if the suggestion agent read it there), cost, vendor and how to order. Plus totals (low, due, inactive), the categories, and whether this person may change items beyond counting (canManage). Filter by words ("towels"), by low or due, or by category. Available only when the person holds the Inventory page.',
          inputSchema: z.object({
            query: z
              .string()
              .max(120)
              .optional()
              .describe('Words to match against name, category, location, vendor, or how to order.'),
            filter: z
              .enum(['all', 'low', 'due', 'inactive'])
              .optional()
              .describe('low = at or below its re-order level; due = due for a count; inactive = set aside. Default all active items.'),
            category: z.string().max(60).optional(),
            limit: z.number().int().min(1).max(120).optional().describe('Max items (default 120).'),
          }),
          execute(input, ctx) {
            return getInventory(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
      };
    },
  },
});
