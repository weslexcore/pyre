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
// the Social page's design tools, which save design files as the person
// (lib/knowledge/social.ts), and the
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
// (propose_*, suggest_*, send_email, send_push, draft_schedule, revise_schedule_draft,
// save_social_design, archive_social_design)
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
import { webFetch } from 'eve/tools/web_fetch';
import { z } from 'zod';
import { readArea } from '../lib/knowledge/area-reads';
import { lookModelOutput } from '../lib/media/look';
import { lookAtMediaAsPerson, lookAtNoteAttachment, MEDIA_SOURCES } from '../lib/media/open';
import { auditModelCall } from '../lib/knowledge/audit';
import {
  ARTIFACT_AUTHORING,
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
import { sendEmail } from '../lib/knowledge/email';
import { sendPush } from '../lib/knowledge/push';
import { delegate, delegateInput, webHelperTools } from '../lib/knowledge/helpers';
import { getInventory, getInventoryOrders } from '../lib/knowledge/inventory';
import { getShiftNotes, getWaterLog, readIncident } from '../lib/knowledge/logs';
import { listPages, openPage } from '../lib/knowledge/pages';
import { momenceInputSchema, momenceToolDescription, queryMomence } from '../lib/knowledge/momence';
import { getShifts } from '../lib/knowledge/schedule';
import {
  getAvailability,
  getDuties,
  getScheduleChanges,
  getScheduleRequests,
  getTimesheet,
} from '../lib/knowledge/schedule-reads';
import {
  getOpeningHours,
  getScheduleDraft,
  proposeOpeningHours,
  proposeScheduleReview,
  proposeShifts,
  reviseScheduleDraft,
  startScheduleDraft,
} from '../lib/knowledge/schedule-drafts';
import {
  proposeAvailability,
  proposeRequestDecisions,
  proposeShiftCrew,
} from '../lib/knowledge/schedule-edits';
import { KNOWLEDGE_SOURCES, searchKnowledge } from '../lib/knowledge/search';
import {
  archiveSocialDesign,
  DESIGN_KINDS,
  SIZE_KEYS,
  saveSocialDesign,
  withPreviewUrls,
} from '../lib/knowledge/social';
import { readSop, sopTableOfContents } from '../lib/knowledge/sops';
import { queryStripe, stripeInputSchema, stripeToolDescription } from '../lib/knowledge/stripe';
import {
  getMessages,
  readMessage,
  reviseSuggestion,
  suggest,
  suggestInventory,
} from '../lib/knowledge/suggest';
import {
  type FetchedPage,
  readWebPage,
  searchWeb,
  webOffError,
} from '../lib/knowledge/web';
import { readPublicPdf } from '../lib/knowledge/web-pdf';
import { askedUrls, sessionKnownUrls } from '../lib/knowledge/web-state';
import {
  cardMentionOf,
  emailRunOf,
  intelligenceOf,
  type KnowledgeScope,
  resolveRole,
  routineRunOf,
  suggestTargetOf,
} from '../lib/role';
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

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/**
 * A recurring task: finishing the card brings it back to the board's first
 * open column, due one interval after its due date.
 */
const repeatRule = z
  .object({
    every: z.number().int().min(1).max(365).describe('How many units between rounds (1 = every).'),
    unit: z.enum(['day', 'week', 'month', 'year']),
  })
  .describe(
    'Makes it a recurring task: when it is finished it comes back, due one interval after its due date. Give dueDate as the first round; without one it starts due today.'
  );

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

function scopeOf(ctx: {
  session?: { auth?: Parameters<typeof resolveRole>[0] };
}): KnowledgeScope {
  const { role, scope } = resolveRole(ctx.session?.auth);
  if (role !== 'knowledge') {
    throw new Error('Knowledge tools are only available in knowledge sessions.');
  }
  return scope;
}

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
        create_artifact: defineTool({
          description:
            'Build an artifact: a page of HTML, CSS and JavaScript drawn in the chat under your answer, for what markdown cannot carry. A dashboard with live numbers and charts, a formatted document or plan, a tracker, a calculator. The person can keep it, open it beside any page or as a full page, and share it with colleagues. Use it when they ask for a dashboard, a document, a report, a plan or "something I can come back to", not for an ordinary answer. Before writing code against a source, call read_artifact_data to see exactly what it returns.\n' +
            ARTIFACT_AUTHORING,
          inputSchema: z.object({
            title: z.string().min(1).max(120).describe('Its name, plain: "Weekly business overview".'),
            kind: z
              .enum(['dashboard', 'document', 'page'])
              .describe('dashboard: numbers that update; document: something to read (a plan, a report); page: anything else.'),
            html: z.string().min(1).max(300000).describe('The body of the page.'),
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
            'Change an artifact this person owns: exact find-and-replace edits to its page (preferred: each find is text copied from read_artifact that matches one place), or html to replace the whole page, and/or a new title. save: true keeps it when they ask. Every open copy redraws, for the people it is shared with too. Read it with read_artifact first unless you wrote it earlier in this conversation and have not changed it since.',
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
            'Make one read exactly as an artifact page would with pyre.read(source, input), as this person: the real result, in the shape the page will receive. Call it before writing a page against a source, so the script uses field names that exist. Sources are listed under create_artifact.',
          inputSchema: z.object({
            source: z.string().min(1).max(60).describe('The source name, e.g. business_overview or schedule_timesheet.'),
            input: z.record(z.string(), z.unknown()).optional().describe('The input the page will pass.'),
          }),
          execute(input, ctx) {
            return readArtifactData(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_schedule_requests: defineTool({
          description:
            'Requests on the staff schedule (/admin/schedule), by kind: shift requests (someone asking to work a shift), sub requests (someone asking for cover; who claimed it), swap offers (a teammate offering their own shift in exchange for one up for a sub), and hours changes (someone asking to come in early or stay late). Each with the person, the shift (weekday, date, times), what was asked, any note, and how it was decided (status, by whom, when, and the reason). Default: what is still open, for everyone the person may see. A schedule manager sees everyone\'s, with reasons and notes; anyone else sees their own, plus every open sub request and the swap offers on it (anyone may claim or offer). For "did my request go through", "who asked for a sub this week", "what is waiting on me to approve", "who claimed Sarah\'s Saturday". Times are Eastern.',
          inputSchema: z.object({
            type: z
              .enum(['shift', 'sub', 'swap', 'hours', 'all'])
              .optional()
              .describe('One kind of request, or all (default).'),
            status: z
              .enum(['open', 'decided', 'all'])
              .optional()
              .describe(
                'open (default): still waiting on a decision. decided: approved, denied, claimed, cancelled, declined, withdrawn. all: both.'
              ),
            person: z
              .string()
              .max(100)
              .optional()
              .describe('Only this person\'s ("me" for the asker, or a name); omit for everyone visible.'),
            from: dateString.optional().describe('Earliest shift date, inclusive.'),
            to: dateString.optional().describe('Latest shift date, inclusive.'),
            limit: z.number().int().min(1).max(200).optional().describe('Max rows per kind (default 60).'),
          }),
          execute(input, ctx) {
            return getScheduleRequests(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_availability: defineTool({
          description:
            'Availability on the staff schedule (/admin/schedule/availability) for a date window: time off (one-off dates and recurring weekly blocks, all day or between times, emergencies marked), who is out day by day, and shift preferences (target hours per week, min/preferred/max shifts per week, scheduling notes in their own words). A schedule manager sees everyone\'s, plus the active roster, so "who is free Saturday" is the roster minus who is out (and minus who is already on a shift — get_shifts). Anyone else sees only their own. Default window: the next four weeks.',
          inputSchema: z.object({
            person: z
              .string()
              .max(100)
              .optional()
              .describe('Only this person ("me" for the asker, or a name); omit for everyone visible.'),
            from: dateString.optional().describe('First day, inclusive (default today).'),
            to: dateString
              .optional()
              .describe('Last day, inclusive (day-by-day lists stop after 31 days).'),
          }),
          execute(input, ctx) {
            return getAvailability(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_duties: defineTool({
          description:
            'Duties on the staff schedule (/admin/schedule/duties): the duty catalog (set-up and break-down halves, the in-session roles, and off-shift duties like filling the carboys) with what each covers, the days it runs, its SOP link, and — for duties that need training — who is trained (and whether the asker is); plus the off-shift duties day by day for a window: who has each, which are still open, and which were ticked done. Who holds which duty on a shift is on each crew member in get_shifts. Everyone on the schedule sees all of this. Default window: the next two weeks.',
          inputSchema: z.object({
            person: z
              .string()
              .max(100)
              .optional()
              .describe('Only off-shift duties this person has ("me" or a name); omit for all.'),
            from: dateString.optional().describe('First day, inclusive (default today).'),
            to: dateString.optional().describe('Last day, inclusive (at most 31 days).'),
          }),
          execute(input, ctx) {
            return getDuties(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_timesheet: defineTool({
          description:
            'The timesheet (/admin/schedule/timesheet): scheduled hours by Monday–Sunday week and in total per person — shift count, hours, stipend hours (recurring paid extras like ordering supplies), and pay (hours × rate) where the person may see it — plus the stipends in effect and upcoming paydays. Schedule managers and timesheet holders see everyone\'s hours; only timesheet holders see other people\'s pay; everyone else sees only their own hours and pay. Default: the last four weeks and this one (whole weeks, at most 26). For "how many hours did I work this pay period", "what will I be paid", "who is over their target", "what was labor last week".',
          inputSchema: z.object({
            person: z
              .string()
              .max(100)
              .optional()
              .describe('Only this person ("me" or a name); omit for everyone visible.'),
            from: dateString.optional().describe('A day in the first week.'),
            to: dateString.optional().describe('A day in the last week.'),
          }),
          execute(input, ctx) {
            return getTimesheet(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_schedule_changes: defineTool({
          description:
            'The schedule change log (/admin/schedule/changes), newest first: who changed what and when — shifts, assignments, time off, requests and their decisions, sub requests and swaps, drafts approved or discarded, duty assignments and training, preference edits, pay periods marked paid, the standing instructions, and the Momence sync. For "who moved my shift", "when was Saturday changed", "what did the sync do this morning". Only for people with change-log access.',
          inputSchema: z.object({
            entityType: z
              .enum([
                'shift',
                'assignment',
                'time_off',
                'proposal',
                'sync',
                'request',
                'sub_request',
                'agent_instructions',
                'staff_prefs',
                'duty_assignment',
                'duty_training',
                'swap_offer',
                'pay_period',
              ])
              .optional()
              .describe('Only one kind of change.'),
            query: z
              .string()
              .max(100)
              .optional()
              .describe('Words to find in the change summary or the name of who made it.'),
            from: dateString.optional().describe('Earliest day, inclusive.'),
            to: dateString.optional().describe('Latest day, inclusive.'),
            limit: z.number().int().min(1).max(200).optional().describe('Max entries (default 40).'),
          }),
          execute(input, ctx) {
            return getScheduleChanges(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_checklist_runs: defineTool({
          description:
            'The SOP checklist-run log (/admin/sops/runs): who ran which checklist (opening, closing, deep clean…), when, whether it was completed, left unfinished or is still open, and which items were skipped or never done — only for checklists the asker may read. Default: the last 7 days (today only for status "open"; the last 90 days when a checklist is named). The list already names skipped and missed items; ask for detail or one run id only when the item-by-item record (who checked each item, when) is needed. For "did anyone do the closing checklist last night?", "what was skipped on Saturday\'s opening?", "who ran the deep clean last?", "anything open right now?".',
          inputSchema: z.object({
            sop: z
              .string()
              .max(80)
              .optional()
              .describe('The checklist: its slug or words from its title ("closing", "deep clean").'),
            from: dateString.optional().describe('Earliest run date (Eastern), inclusive.'),
            to: dateString.optional().describe('Latest run date (Eastern), inclusive.'),
            status: z
              .enum(['all', 'open', 'completed', 'unfinished', 'finished'])
              .optional()
              .describe('open = still running; completed; unfinished = closed short; finished = completed or unfinished. Default all.'),
            person: z
              .string()
              .max(100)
              .optional()
              .describe('"me" or a name: runs they started, ended, or checked items in.'),
            gaps: z.boolean().optional().describe('Only runs where something was skipped or left undone.'),
            detail: z.boolean().optional().describe('Add the item-by-item record to each run (few runs).'),
            id: z.string().max(40).optional().describe('One run in full, by id.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max runs (default 20; 3 with detail).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'checklist_runs', input, ctx.abortSignal);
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
        get_lost_found: defineTool({
          description:
            'The Lost & Found log (/admin/lost-found): items guests left behind, where each is kept, whose it is if known, how many photos it has, whether guests from the sessions it was found after were emailed and what they answered, and its status (unclaimed, claimed, picked up, due for donation, donated to Furbish Thrift after 30 days, discarded). A list gives one line per item with its link; pass id (uuid or LF- case number) for one item in full with who was asked and its history. Default: items still on hand (everything when searching by words). For "did anyone turn in a black water bottle?", "what\'s still unclaimed?", "what goes to Furbish this week?" (donateBy: the end of the week).',
          inputSchema: z.object({
            query: z.string().max(100).optional().describe('What the guest would call it ("black bottle", "ring").'),
            status: z
              .string()
              .max(30)
              .optional()
              .describe('on_hand (default), claims, closed, all, or one of unclaimed, claim_pending, claimed, due_for_donation, picked_up, donated, discarded.'),
            from: dateString.optional().describe('Earliest found date, inclusive.'),
            to: dateString.optional().describe('Latest found date, inclusive.'),
            donateBy: dateString.optional().describe('Items whose 30-day donation date falls on or before this day.'),
            asked: z.enum(['asked', 'not_asked', 'any']).optional().describe('Whether any guest was emailed about it.'),
            id: z.string().max(60).optional().describe('One item in full: its id or LF- case number.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max items (default 25).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'lost_found', input, ctx.abortSignal);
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
        get_suggestions: defineTool({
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
        revise_suggestion: defineTool({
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
        get_schedule_lint: defineTool({
          description:
            'Runs the Schedule Lint checks (/admin/schedule-lint) against the Momence class schedule and returns what they found: regular sessions under a special event, untagged sessions, drafts starting soon, duplicates, capacity outliers, the schedule running out, and the admins\' own rules (opening hours, required tags, expected capacity, lengths). Severity cancel = take it off the calendar, fix = the session is wrong, notice = worth a look. Default: unresolved findings for the next two weeks. For "is anything wrong with next week\'s classes?", "any overlaps on Saturday?", "which issues are still unresolved?", "what did we mark as fine?".',
          inputSchema: z.object({
            from: dateString.optional().describe('First session date (default today).'),
            to: dateString.optional().describe('Last session date (default two weeks out; at most 59 days ahead).'),
            rule: z
              .union([z.string().max(60), z.array(z.string().max(60)).max(10)])
              .optional()
              .describe('One check or several: overlap, untagged, draft, duplicate, capacity, horizon, opening hours, duration, or words from a rule name.'),
            severity: z
              .union([z.enum(['cancel', 'fix', 'notice']), z.array(z.enum(['cancel', 'fix', 'notice'])).max(3)])
              .optional()
              .describe('Default all severities.'),
            status: z.enum(['unresolved', 'resolved', 'all']).optional().describe('Default unresolved.'),
            query: z.string().max(80).optional().describe('Words from the session or event title, or the finding.'),
            includeDisabled: z.boolean().optional().describe('Also run rules that are switched off.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max findings (default 25).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'schedule_lint', input, ctx.abortSignal);
          },
        }),
        find_a_time: defineTool({
          description:
            "Finds times a group of staff are all free (/admin/schedule/find-a-time): their time off and existing shifts count as busy. Returns each shared free block at least as long as asked, within the dates and time of day given, soonest first; when little fits, also the closest days with who is free and who is busy (only as time off or the shift they are on). For meetings, trainings, or a shift a group works together: \"when can Sam, Wes and Ana all meet next week?\", \"a 2-hour slot this weekend when both leads are free\". Only for people who manage the schedule; it finds a time, it does not book one.",
          inputSchema: z.object({
            people: z
              .array(z.string().max(60))
              .min(1)
              .max(12)
              .describe('Names as the roster has them; "me" for the asker, "leads" for every shift lead.'),
            from: dateString.optional().describe('First day (default today).'),
            to: dateString.optional().describe('Last day (default six days after from; at most 31 days).'),
            durationMinutes: z.number().int().min(15).max(720).optional().describe('How long it must be (default 60).'),
            earliest: z.string().max(12).optional().describe('Earliest start, e.g. "9am" or "17:00" (default 08:00).'),
            latest: z.string().max(12).optional().describe('Latest end, e.g. "9pm" (default 22:00).'),
            days: z
              .union([z.string().max(40), z.array(z.string().max(12)).max(7)])
              .optional()
              .describe('any (default), weekdays, weekends, or day names.'),
            limit: z.number().int().min(1).max(50).optional().describe('Max slots (default 10).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'find_a_time', input, ctx.abortSignal);
          },
        }),
        get_guest_sessions: defineTool({
          description:
            "Who's coming (/admin/guests/sessions): the day's sessions with start and end (Eastern), booked count, and spots left; for the few sessions you narrow to, who is booked — name, checked in or not, profile summary, roster preferences, latest staff note. A bare day returns counts only: narrow with time, partOfDay, or session to get names, or guest to find which session someone is in. Never returns guest contact details. Needs guest profiles switched on (if they are off, use get_guest_checkins). For \"who's in the 4pm?\", \"how many are booked tomorrow morning?\", \"is Maria coming today?\", \"any first-timers in the 6pm?\" (detail).",
          inputSchema: z.object({
            date: z.string().max(10).optional().describe('YYYY-MM-DD, today, tomorrow, or yesterday (default today).'),
            time: z.string().max(12).optional().describe('A start time ("16:00", "4pm"); an hour alone matches that hour.'),
            partOfDay: z.enum(['morning', 'afternoon', 'evening']).optional(),
            session: z.string().max(80).optional().describe('Words from the class name, or a session id.'),
            guest: z.string().max(80).optional().describe('A guest name: only sessions they are booked on.'),
            roster: z.boolean().optional().describe('Load who is booked (default: only when 3 or fewer sessions match).'),
            detail: z.boolean().optional().describe('Add first visit, membership and visit count per guest (2 sessions at most).'),
            limit: z.number().int().min(1).max(60).optional().describe('Max sessions (default 30).'),
            guestLimit: z.number().int().min(1).max(80).optional().describe('Max guests per session (default 30).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'guest_sessions', input, ctx.abortSignal);
          },
        }),
        get_guest_checkins: defineTool({
          description:
            "Check Ins (/admin/guests/check-ins): who is checked in now and how their sessions are going — when they checked in, when their time ends, minutes left or over, which check-ins are due or overdue — and who has not arrived yet. Default: guests on the floor now (sessions from the last four hours and the next hour). For \"who's still in the sauna?\", \"whose time is up?\" (status attention), \"who's due their 15-minute check?\", \"has John checked in?\", \"who's still to arrive for the 6pm?\".",
          inputSchema: z.object({
            view: z.enum(['floor', 'current', 'next', 'day']).optional().describe('Default floor; day for a whole day.'),
            date: z.string().max(10).optional().describe('YYYY-MM-DD, today, tomorrow, or yesterday (implies view day).'),
            status: z
              .enum(['here', 'due', 'over', 'attention', 'waiting', 'earlier', 'all'])
              .optional()
              .describe('here = on the floor; attention = due or over; waiting = booked, not here yet; earlier = checked out or no-show.'),
            time: z.string().max(12).optional().describe('A session start time ("18:00", "6pm").'),
            partOfDay: z.enum(['morning', 'afternoon', 'evening']).optional(),
            session: z.string().max(80).optional().describe('Words from the class name, or a session id.'),
            guest: z.string().max(80).optional().describe('One guest by name.'),
            detail: z.boolean().optional().describe('Add their plan (member, pack, drop-in) and first-visit flag.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max guests (default 40).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'guest_checkins', input, ctx.abortSignal);
          },
        }),
        get_guest_profile: defineTool({
          description:
            "One guest's profile (/admin/guests): the staff summary, their answers to the profile questions (heat, scents…), staff notes, and from Momence their visit history, habits, upcoming bookings, and what they are on. Give a name; when several guests match you get a short list — call again with memberId. Use include to fetch only what was asked (notes alone makes no Momence call). Never returns contact details. Needs guest profiles switched on. For \"does Maria have any notes?\", \"what does John usually book?\", \"is Sam a member?\", \"when is Priya next in?\".",
          inputSchema: z.object({
            name: z.string().min(2).max(80).optional().describe('The guest name to look up.'),
            memberId: z.string().max(20).optional().describe('Open this guest directly (from a match list or another read).'),
            include: z
              .array(z.enum(['preferences', 'notes', 'visits', 'purchases']))
              .max(4)
              .optional()
              .describe('What to fetch (default all four).'),
            notesLimit: z.number().int().min(1).max(50).optional().describe('Max notes (default 10).'),
            limit: z.number().int().min(1).max(20).optional().describe('Max matches when the name is ambiguous (default 8).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'guest_profile', input, ctx.abortSignal);
          },
        }),
        get_campaigns: defineTool({
          description:
            'The Campaigns tool (/admin/campaigns): marketing campaigns (type, phase, run dates, goals) and the tagged links made for each placement, with short links, QR targets, and all-time clicks. No arguments lists the campaigns not archived, one line each; campaign gives one campaign\'s goals and every placement link; link (and/or placement) finds a link across campaigns and standalone short links. For "what campaigns are running?" (status live), "what placements does the holiday campaign have?", "what\'s the short link for the gym flyer?" (link: "gym flyer").',
          inputSchema: z.object({
            campaign: z.string().max(100).optional().describe('A campaign by name words, slug, or id.'),
            status: z
              .enum(['active', 'live', 'upcoming', 'ended', 'archived', 'all'])
              .optional()
              .describe('Default active (not archived) for a list, all when a campaign is named.'),
            type: z.enum(['event', 'sale', 'newsletter', 'launch', 'evergreen', 'other']).optional(),
            link: z.string().max(100).optional().describe('Words to find a link: placement, note, utm values, short code.'),
            placement: z.string().max(60).optional().describe('A placement or group (qr-print, print, social…).'),
            includeStandalone: z.boolean().optional().describe('Include standalone short links in a link search (default true).'),
            limit: z.number().int().min(1).max(150).optional().describe('Max campaigns (default 25) or links (default 40).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'campaigns', input, ctx.abortSignal);
          },
        }),
        get_campaign_performance: defineTool({
          description:
            'The campaign performance report (/admin/campaigns/performance): short-link clicks, visits, mailing-list and intro-offer signups, bookings, and intro, pack and membership purchases, attributed by first-touch utm_campaign over the last 7, 30, or 90 days — per campaign (with progress against each campaign\'s own goals, judged against pace while it runs), per placement link, or per utm_source. Pick only the metrics the question needs. For "how is the holiday campaign doing against its goals?", "which placement drove the most bookings last month?" (groupBy placement, sortBy bookings), "which channel brings the most visitors?" (groupBy source). The newsletter\'s results are here, under its campaign.',
          inputSchema: z.object({
            campaign: z.string().max(100).optional().describe('Narrow to a campaign by name words, slug, or id.'),
            days: z.number().int().min(1).max(365).optional().describe('7, 30, or 90 (others snap up). Default 30, or the campaign\'s goal window when one is named.'),
            groupBy: z.enum(['campaign', 'placement', 'source']).optional().describe('Default campaign.'),
            metrics: z
              .array(
                z.enum([
                  'clicks',
                  'pageviews',
                  'visitors',
                  'mailingListSignups',
                  'introOfferSignups',
                  'bookings',
                  'introPurchases',
                  'creditPacks',
                  'memberships',
                ])
              )
              .max(9)
              .optional()
              .describe('Only these numbers (default all).'),
            sortBy: z.string().max(30).optional().describe('A metric to sort by, descending (default visitors).'),
            status: z.enum(['active', 'live', 'upcoming', 'ended', 'archived', 'all']).optional(),
            hideEmpty: z.boolean().optional().describe('Leave out rows with nothing in the chosen metrics (default true).'),
            limit: z.number().int().min(1).max(100).optional().describe('Max rows (default 20).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'campaign_performance', input, ctx.abortSignal);
          },
        }),
        get_email_stats: defineTool({
          description:
            'Email performance from the send log (/admin/email): sends, failures, suppressions, and delivery, open, click and bounce rates for a window up to 90 days, grouped by template, journey, journey step, kind, campaign, or day; plus recent failed sends (template and error — never the recipient) and new suppressions by reason. The newsletter is in this log too: each copy is template newsletter under the issue\'s campaign slug, so campaign: <slug> reads one issue\'s delivery; its visits and signups are on get_campaign_performance. Open tracking is off, so opens are undercounted: lead with delivered and clicked. For "any email errors today?" (days 1), "which journey has the worst click rate?" (groupBy journey, sortBy clickRate, order asc), "how did the November newsletter land?" (campaign: its slug, groupBy none), "how many emails went out this week?".',
          inputSchema: z.object({
            days: z.number().int().min(1).max(90).optional().describe('The last N days through today (default 14).'),
            from: dateString.optional().describe('First day (Eastern), instead of days.'),
            to: dateString.optional().describe('Last day (Eastern), inclusive.'),
            groupBy: z.enum(['template', 'journey', 'step', 'kind', 'campaign', 'day', 'none']).optional().describe('Default template.'),
            template: z.string().max(60).optional().describe('Part of a template key.'),
            journey: z.string().max(80).optional().describe('A journey by id or name words.'),
            kind: z.enum(['marketing', 'transactional']).optional(),
            campaign: z.string().max(60).optional().describe('Part of the send\'s campaign slug (a newsletter issue\'s, a journey\'s).'),
            sortBy: z
              .enum(['sent', 'failed', 'suppressed', 'failureRate', 'deliveryRate', 'openRate', 'clickRate', 'bounceRate'])
              .optional(),
            order: z.enum(['asc', 'desc']).optional(),
            minSent: z.number().int().min(0).max(100000).optional().describe('Leave out groups with fewer sends (default 0; 5 when sorting by a rate).'),
            limit: z.number().int().min(1).max(100).optional().describe('Max groups (default 15).'),
            errors: z.number().int().min(0).max(50).optional().describe('Recent failures to list (default 10; 0 for none).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'email_stats', input, ctx.abortSignal);
          },
        }),
        get_business_numbers: defineTool({
          description:
            'The business numbers for a date range, by day, week or month: revenue (net of refunds, on the day paid), labor cost and operating costs (fixed, rent, fees), profit and margin, open hours, revenue and labor per open hour, labor as a share of revenue, visits (attendance), no-shows, occupancy, new members and active recurring members. Returns `buckets` (one per period), `summary` (totals for the range through today, and for the equal-length period just before, to compare), `costs` (each operating cost as entered in Settings) and `sync` (when the Momence half was last pulled, and whether it is stale). Null means no data covers that period; 0 is a real zero. A bucket marked `future` is still in progress. Labor comes live from the schedule; the rest is pulled from Momence once a day. For "how did we do last month", "are we profitable", "labor as a percent of revenue by week", "what do we pay for software". Only for people given the business numbers.',
          inputSchema: z.object({
            group: z.enum(['day', 'week', 'month']).optional().describe('Size of each bucket (default week; weeks start Monday).'),
            start: dateString.optional().describe('First day (Eastern), with end. Omit both for the last eight weeks and this one.'),
            end: dateString.optional().describe('Last day (Eastern), inclusive. At most 400 days by day, 800 by week, 1600 by month.'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'business_overview', input, ctx.abortSignal);
          },
        }),
        get_journeys: defineTool({
          description:
            'The email journeys (/admin/journeys): every automated customer email sequence, one line each — status (live, on in test mode, off, archived), trigger (books a session, makes a purchase, joins the mailing list, matches an audience, added by hand), step count, the campaign its links report into, people active/completed/exited, and the last 30 days sent, delivered and clicked; the section each is filed under and the whole page in order (`arrangement`: each section top to bottom, null for no section, with its journeys, archived ones marked). For "what journeys do we have?", "is the welcome email on?", "which journey sends the most?". Then read_journey for one in full.',
          inputSchema: z.object({
            query: z.string().max(80).optional().describe('Name words or id to narrow the list.'),
            includeArchived: z.boolean().optional().describe('Include archived journeys (default false).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'journeys', input, ctx.abortSignal);
          },
        }),
        read_journey: defineTool({
          description:
            'One email journey in full (/admin/journeys/<id>): its trigger and conditions, each step (timing, subject, skip rules), its revision and whole definition (what suggest_journey_edit is made against), Momence tags it names that do not exist, and its funnel over 7, 30 or 90 days — entered, finished, left and turned away with reasons, and each step\'s sent, delivered, clicked, bounced and skipped. With stepKey, that step rendered as subject and plain text with sample merge values. Read it before describing or suggesting a change to a journey.',
          inputSchema: z.object({
            id: z.string().min(1).max(80).describe('The journey id, or its name words.'),
            stepKey: z.string().max(60).optional().describe('Render this step as it would send.'),
            days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional().describe('Funnel window (default 30).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'journey', input, ctx.abortSignal);
          },
        }),
        get_newsletters: defineTool({
          description:
            'The newsletter issues (/admin/newsletters): each issue\'s subject, campaign slug, list (newsletter, volunteer, or segment with the segment named), state (draft, scheduled, sending, sent, cancelled), and once it went out, how many were sent, suppressed and failed; the section each is filed under and the whole page in order (`arrangement`: each section top to bottom, null for no section, with its issues); plus how many people each list and segment reaches. For "has the December newsletter gone out?", "how many people are on the mailing list?". Then read_newsletter for one issue.',
          inputSchema: z.object({
            status: z.enum(['draft', 'sending', 'sent', 'cancelled']).optional(),
            limit: z.number().int().min(1).max(50).optional().describe('Max issues (default 12).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'newsletters', input, ctx.abortSignal);
          },
        }),
        read_newsletter: defineTool({
          description:
            'One newsletter issue (/admin/newsletters/<id>): its content and updatedAt (what suggest_newsletter_edit is made against), its text as it renders, what would stop it being sent, and for an issue that went out, sent, delivered, clicked and bounced with rates. Site visits and signups from it are on get_campaign_performance under its campaign slug. Read it before describing or suggesting a change to an issue.',
          inputSchema: z.object({
            id: z.string().max(80).optional().describe('The issue id.'),
            campaign: z.string().max(64).optional().describe('Or its campaign slug, e.g. newsletter-2026-12.'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'newsletter', input, ctx.abortSignal);
          },
        }),
        get_email_templates: defineTool({
          description:
            'The emails the app can send (/admin/email-templates): every template key, whether it is live or gated to the whitelist, and where its words are: in the database (editable on /admin/email-templates), in code, or written on a dashboard page (journeys, newsletters, messages). With key, that template rendered from sample data as subject and plain text; for a database template also its stored doc (subject, preheader, content blocks), revision, the fields it can fill in and the sections (slots) it must keep: what suggest_template_edit is made against. For "what does the booking confirmation say?", "is the partner verified email live?". Code templates cannot be edited from the dashboard; a copy change to one is a developer task (a board card). Also the templates the team made to start newsletters and journey emails from (teamTemplates; pass an id as key for its whole content), what each template is for, and the arrangement of the page: its sections and what is in each.',
          inputSchema: z.object({
            key: z.string().max(60).optional().describe('A template key from the list, e.g. confirmation.'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'email_templates', input, ctx.abortSignal);
          },
        }),
        get_subscribers: defineTool({
          description:
            'The mailing list (/admin/subscribers): who is on it, or left it, 50 a page, with each person\'s name, email, status, date joined, source and date last contacted, and the total. Filter by query (words from a name, email, phone number or source), status, or segment. With email, that one person in full instead: phone, tags (Momence\'s and the team\'s own), segments, each journey they are or were in with its steps, the emails sent to them with whether each was delivered and clicked, and the history of their subscription and details. For "is Maria on the list?", "who unsubscribed lately?" (status unsubscribed), "what have we sent Sam?". For counts alone, use get_segments.',
          inputSchema: z.object({
            email: z.string().max(320).optional().describe('One person in full; leave the other filters out.'),
            query: z.string().max(100).optional(),
            status: z
              .enum(['subscribed', 'unsubscribed', 'bounced', 'complained', 'all'])
              .optional()
              .describe('Default subscribed.'),
            segment: z.string().max(80).optional().describe('A segment by name or id.'),
            sortBy: z
              .enum(['firstName', 'lastName', 'email', 'phone', 'joined', 'source', 'lastContacted', 'status'])
              .optional()
              .describe('Default joined, newest first.'),
            order: z.enum(['asc', 'desc']).optional(),
            page: z.number().int().min(1).max(10000).optional().describe('From 1.'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'subscribers', input, ctx.abortSignal);
          },
        }),
        get_segments: defineTool({
          description:
            'The mailing list\'s segments (/admin/segments): each with its rules (raw and in words), how many people are in it, how many a newsletter would reach, and how many were added by hand; plus how many people the whole list holds by status, and the tags and sources rules can use. With rules, only how many people would match them, making nothing: for "how many people clicked in the last 30 days?" or before propose_new_segment.',
          inputSchema: z.object({
            rules: z.object({
              sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
              tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
              withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
              joinedWithinDays: z.number().int().min(1).max(3650).optional(),
              joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
              clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
              notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
            }).optional().describe('Count who matches all of these.'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'segments', input, ctx.abortSignal);
          },
        }),
        get_email_events: defineTool({
          description:
            'The events an email can feature: what is still to come on the public schedule in Momence, special events first, each with its eventId, title, date, time, location, tags, spots left, description, and whether it has a picture. Use it before writing a newsletter, journey email or template that promotes an event ("put the full moon sauna in the January newsletter", "what events could we feature next month?"), then add an event block with the eventId: the email takes the picture, title, description and link from Momence itself.',
          inputSchema: z.object({
            query: z.string().max(80).optional().describe('Words from the title, tags or description.'),
            from: z.string().max(10).optional().describe('First day, YYYY-MM-DD (Eastern).'),
            to: z.string().max(10).optional().describe('Last day, YYYY-MM-DD (Eastern).'),
            specialOnly: z.boolean().optional().describe('Only events tagged as special events, not regular sessions.'),
            limit: z.number().int().min(1).max(50).optional().describe('Max events (default 15).'),
          }),
          execute(input, ctx) {
            return readArea(scopeOf(ctx), 'email_events', input, ctx.abortSignal);
          },
        }),
        query_momence: defineTool({
          description: momenceToolDescription(),
          inputSchema: momenceInputSchema,
          execute(input, ctx) {
            return queryMomence(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        query_stripe: defineTool({
          description: stripeToolDescription(),
          inputSchema: stripeInputSchema,
          execute(input, ctx) {
            return queryStripe(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        get_social_guide: defineTool({
          description:
            "The Social & Print page's house rules for a design: how its two files are built (pages, no scripts, which images may load), the brand colors and fonts as CSS variables, every size with its pixels and bleed, and the shared images. Also the kinds and size names save_social_design takes. Read it once in a conversation before writing or changing a design.",
          inputSchema: z.object({}),
          async execute(_input, ctx) {
            return withPreviewUrls(await readArea(scopeOf(ctx), 'social_guide', {}, ctx.abortSignal));
          },
        }),
        get_social_designs: defineTool({
          description:
            'The designs on the Social & Print page (/admin/social): posts, stories, menus, cards, signs, flyers, and the templates new ones start from. Newest change first, one line each: slug, title, kind, sizes, pages, revision, what it started from, and its previewUrl. For "do we have a drinks menu?", "what card templates are there?", and before making a design, to find the closest one to start from.',
          inputSchema: z.object({
            query: z.string().max(100).optional().describe('Words from the title, slug or description ("drinks", "gift card").'),
            kind: z.enum(DESIGN_KINDS).optional(),
            includeArchived: z.boolean().optional().describe('Include designs set aside. Default false.'),
            limit: z.number().int().min(1).max(100).optional().describe('Max designs (default 30).'),
          }),
          async execute(input, ctx) {
            return withPreviewUrls(await readArea(scopeOf(ctx), 'social_designs', input, ctx.abortSignal));
          },
        }),
        read_social_design: defineTool({
          description:
            'One design or template in full: its title, kind, sizes, pages, revision, previewUrl, and its two files (html and css) whole. What save_social_design changes are made against, and what a new design copies with fromSlug.',
          inputSchema: z.object({
            slug: z.string().min(1).max(80).describe('The slug from get_social_designs.'),
          }),
          async execute(input, ctx) {
            return withPreviewUrls(await readArea(scopeOf(ctx), 'social_design', input, ctx.abortSignal));
          },
        }),
        save_social_design: defineTool({
          description:
            "Make a design on the Social & Print page, or change one. New: title, kind and its files (html and css, built as get_social_guide says), and sizes when the kind's default doesn't fit; or fromSlug to copy a design or template and give only what differs. Change: the design's slug, the revision you read with read_social_design as baseRevision, and only the file that changes, whole. Pages come from the markup. The files are cleaned before they are stored (`removed` says what was taken out). Every save is a new revision and the old one is kept. Saves straight away as a draft on the page (nothing is posted or printed) and returns the design with its previewUrl to link in the answer.",
          inputSchema: z.object({
            slug: z.string().min(1).max(80).optional().describe('Omit for a new design; the slug of the design to change.'),
            title: z.string().min(1).max(200).optional().describe('Required for a new design unless fromSlug gives one.'),
            kind: z.enum(DESIGN_KINDS).optional().describe('Required for a new design unless fromSlug gives it.'),
            sizes: z
              .array(z.enum(SIZE_KEYS))
              .min(1)
              .max(12)
              .optional()
              .describe("The artboards it exports at. Default: the kind's own (post square, story story, menu/sign/flyer letter, card index-card)."),
            description: z.string().max(2000).optional().describe('What the design is for, for the list.'),
            files: z
              .object({
                html: z.string().max(200_000).optional().describe('The whole markup: one <section class="page" data-page="N"> per page.'),
                css: z.string().max(100_000).optional().describe('The whole stylesheet, using the brand variables.'),
              })
              .optional()
              .describe("The design's files, each whole. On a change, give only the one that changes."),
            fromSlug: z.string().max(80).optional().describe('New design only: the design or template to copy first.'),
            baseRevision: z.number().int().min(0).optional().describe('Required to change a design: the revision you read.'),
            note: z.string().max(300).optional().describe('One line for the history: what changed and why.'),
          }),
          execute(input, ctx) {
            return saveSocialDesign(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        archive_social_design: defineTool({
          description:
            'Set a design aside on the Social & Print page, only when the person asks: it leaves the list and keeps its history. restore: true brings an archived design back. Needs the revision from read_social_design.',
          inputSchema: z.object({
            slug: z.string().min(1).max(80),
            baseRevision: z.number().int().min(0),
            restore: z.boolean().optional(),
          }),
          execute(input, ctx) {
            return archiveSocialDesign(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        get_schedule_draft: defineTool({
          description:
            "The open schedule draft for one week (/admin/schedule): every draft item with its ref (assignment:…, shift:…, duty:…), day, shift, hours, person and duties as one line; the draft's rationale, uncovered-shift count and warnings; and inProgress when a draft or revision someone asked for is still being worked on. When there is no open draft, `last` says how the week's latest one ended (approved, discarded). Read it before describing a draft or proposing a confirmation. Only for people who manage the schedule.",
          inputSchema: z.object({
            weekStart: dateString.describe('Monday of the week.'),
          }),
          execute(input, ctx) {
            return getScheduleDraft(scopeOf(ctx), input.weekStart, ctx.abortSignal);
          },
        }),
        draft_schedule: defineTool({
          description:
            "Start a fresh staffing draft for one week — what the Draft schedule button on the board does: Momence coverage is synced, then the scheduling agent fills the shifts still short of people under every scheduling rule and the standing instructions, and saves a draft nobody else can see. It takes a few minutes; this returns as soon as it has started. A new draft replaces the week's open one (anything already confirmed stays). `note` carries the person's steer for this run (\"give Sarah a shift to lead\"). Only for people who manage the schedule.",
          inputSchema: z.object({
            weekStart: dateString.describe('Monday of the week to draft.'),
            note: z
              .string()
              .max(1000)
              .optional()
              .describe("The person's instructions for this draft, in their words; omit for a plain draft."),
          }),
          execute(input, ctx) {
            return startScheduleDraft(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        revise_schedule_draft: defineTool({
          description:
            "Ask the scheduling agent to change the week's open draft (\"move Sarah to Tuesday evening\", \"no doubles on Saturday\", \"give Wes fewer hours\") — what the board's Revise button does. It keeps the rest of the draft and replaces it with the revised one in a minute or two. Pass the person's request as the note, plainly and completely; you do not edit the draft yourself. Only for people who manage the schedule.",
          inputSchema: z.object({
            weekStart: dateString.describe('Monday of the week whose draft to revise.'),
            note: z.string().min(1).max(1000).describe('The change the person wants.'),
          }),
          execute(input, ctx) {
            return reviseScheduleDraft(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        get_opening_hours: defineTool({
          description:
            'The opening hours the staff schedule is planned from (/admin/schedule/settings, Hours & shifts): the core hours of a regular week, day by day, and the one-off days ahead (extra open hours, closures), each with its id, plus how far ahead shifts are planned. Times are when the doors are open; shifts add set-up before and shutdown after. Read it before proposing a change. Only for people who manage the schedule.',
          inputSchema: z.object({
            from: dateString.optional().describe('First date of one-off days to list; default today.'),
            to: dateString.optional().describe('Last date; default four months on.'),
          }),
          execute(input, ctx) {
            return getOpeningHours(scopeOf(ctx), input, ctx.abortSignal);
          },
        }),
        propose_opening_hours: defineTool({
          description:
            "Propose changes to the opening hours, applied together when the person presses Apply; then the shifts are re-planned from them (staffed shifts are flagged, never moved). Each change is one of: setDay (replace a weekday's core hours with exactly these spans; spans [] closes that day; startsOn/endsOn make it a seasonal timetable beside the regular one), addHours (one more span on a weekday), removeHours (by id), addEvent (a special day: kind open = extra hours with optional staffNeeded, closed = a closure, all day without times, label = a colored marker on the schedule that changes no shifts, like Payday; any of them can repeat weekly, monthly or yearly), updateEvent / removeEvent (by id), addSlot (a shift slot on a weekday: the exact shift to run, with its name, start and end, people needed, whether it needs a shift lead, and regulars — who usually works it — by name; a day with slots gets its shifts from them instead of from its hours), updateSlot / removeSlot (by id). Shifts run at most eight hours. Times are 24-hour HH:MM when the doors open and close. Read get_opening_hours first. Only for people who manage the schedule.",
          inputSchema: z.object({
            changes: z
              .array(
                z.discriminatedUnion('op', [
                  z.object({
                    op: z.literal('setDay'),
                    day: z.string().max(12).describe('Weekday name, e.g. "Wednesday".'),
                    spans: z
                      .array(
                        z.object({
                          opensAt: z.string().max(5),
                          closesAt: z.string().max(5),
                          label: z.string().max(80).optional(),
                        })
                      )
                      .max(6),
                    startsOn: dateString.optional(),
                    endsOn: dateString.optional(),
                  }),
                  z.object({
                    op: z.literal('addHours'),
                    day: z.string().max(12),
                    opensAt: z.string().max(5),
                    closesAt: z.string().max(5),
                    label: z.string().max(80).optional(),
                    startsOn: dateString.optional(),
                    endsOn: dateString.optional(),
                  }),
                  z.object({ op: z.literal('removeHours'), id: z.string().uuid() }),
                  z.object({
                    op: z.literal('addEvent'),
                    date: dateString.describe('The day, or the first day of a repeat.'),
                    kind: z.enum(['open', 'closed', 'label']),
                    title: z.string().min(1).max(120),
                    startsAt: z.string().max(5).optional(),
                    endsAt: z.string().max(5).optional(),
                    staffNeeded: z.number().int().min(0).max(20).optional(),
                    notes: z.string().max(500).optional(),
                    color: z
                      .enum(['gold', 'sage', 'red', 'blue', 'purple', 'gray'])
                      .nullable()
                      .optional()
                      .describe('How the board draws it; sage is green. Omit for the kind\'s own color.'),
                    repeat: z
                      .object({
                        unit: z.enum(['week', 'month', 'year']),
                        every: z.number().int().min(1).max(12).optional().describe('Default 1.'),
                        daysOfMonth: z
                          .array(z.number().int().min(1).max(31))
                          .max(4)
                          .optional()
                          .describe('Monthly only; 31 = the last day. Default: the date\'s day.'),
                        until: dateString.nullable().optional(),
                        businessDayRule: z
                          .enum(['before', 'after', 'none'])
                          .optional()
                          .describe('A date on a weekend or bank holiday moves to the business day before or after. Paydays use before.'),
                      })
                      .nullable()
                      .optional()
                      .describe('Repeat from the date; null or omitted = that date only.'),
                  }),
                  z.object({
                    op: z.literal('updateEvent'),
                    id: z.string().uuid(),
                    date: dateString.optional(),
                    title: z.string().min(1).max(120).optional(),
                    startsAt: z.string().max(5).nullable().optional(),
                    endsAt: z.string().max(5).nullable().optional(),
                    staffNeeded: z.number().int().min(0).max(20).nullable().optional(),
                    color: z
                      .enum(['gold', 'sage', 'red', 'blue', 'purple', 'gray'])
                      .nullable()
                      .optional()
                      .describe('How the board draws it; sage is green. Omit for the kind\'s own color.'),
                    repeat: z
                      .object({
                        unit: z.enum(['week', 'month', 'year']),
                        every: z.number().int().min(1).max(12).optional().describe('Default 1.'),
                        daysOfMonth: z
                          .array(z.number().int().min(1).max(31))
                          .max(4)
                          .optional()
                          .describe('Monthly only; 31 = the last day. Default: the date\'s day.'),
                        until: dateString.nullable().optional(),
                        businessDayRule: z
                          .enum(['before', 'after', 'none'])
                          .optional()
                          .describe('A date on a weekend or bank holiday moves to the business day before or after. Paydays use before.'),
                      })
                      .nullable()
                      .optional()
                      .describe('Repeat from the date; null or omitted = that date only.'),
                  }),
                  z.object({ op: z.literal('removeEvent'), id: z.string().uuid() }),
                  z.object({
                    op: z.literal('addSlot'),
                    day: z.string().max(12).describe('Weekday name.'),
                    label: z.string().min(1).max(40).optional(),
                    startsAt: z.string().max(5).optional().describe('24-hour HH:MM the shift starts.'),
                    endsAt: z.string().max(5).optional(),
                    staffNeeded: z.number().int().min(0).max(20).optional(),
                    needsShiftLead: z
                      .boolean()
                      .optional()
                      .describe('Whether someone on it must be a shift lead; a new slot does unless false.'),
                    regulars: z
                      .array(z.string().max(120))
                      .max(12)
                      .optional()
                      .describe('Who usually works it, by name; replaces the list.'),
                    notes: z.string().max(500).nullable().optional(),
                    startsOn: dateString.nullable().optional(),
                    endsOn: dateString.nullable().optional(),
                  }),
                  z.object({
                    op: z.literal('updateSlot'),
                    id: z.string().uuid(),
                    day: z.string().max(12).optional(),
                    label: z.string().min(1).max(40).optional(),
                    startsAt: z.string().max(5).optional().describe('24-hour HH:MM the shift starts.'),
                    endsAt: z.string().max(5).optional(),
                    staffNeeded: z.number().int().min(0).max(20).optional(),
                    needsShiftLead: z
                      .boolean()
                      .optional()
                      .describe('Whether someone on it must be a shift lead; a new slot does unless false.'),
                    regulars: z
                      .array(z.string().max(120))
                      .max(12)
                      .optional()
                      .describe('Who usually works it, by name; replaces the list.'),
                    notes: z.string().max(500).nullable().optional(),
                    startsOn: dateString.nullable().optional(),
                    endsOn: dateString.nullable().optional(),
                  }),
                  z.object({ op: z.literal('removeSlot'), id: z.string().uuid() }),
                ])
              )
              .min(1)
              .max(30),
            rationale: z.string().max(600).describe('One line on what this changes, for the person deciding.'),
          }),
          execute(input, ctx) {
            return proposeOpeningHours(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        propose_shifts: defineTool({
          description:
            "Propose adding one-off shifts to the staff schedule (/admin/schedule) that are not opening hours: a deep clean, a training, a maintenance morning. Each is added with nobody on it, as the board's Add shift does, and the sync never moves it; staff it with a draft. Shifts run at most eight hours. Applied only when the person presses Apply. Only for people who manage the schedule.",
          inputSchema: z.object({
            shifts: z
              .array(
                z.object({
                  date: dateString,
                  label: z.string().min(1).max(40).describe('e.g. "Deep clean", "Training".'),
                  startsAt: z.string().max(5).describe('24-hour HH:MM.'),
                  endsAt: z.string().max(5),
                  staffNeeded: z.number().int().min(0).max(20).optional().describe('Default 2.'),
                  needsShiftLead: z
                    .boolean()
                    .optional()
                    .describe('Default true; false for a shift nobody has to lead, like a set-up.'),
                  notes: z.string().max(500).optional(),
                })
              )
              .min(1)
              .max(30),
            rationale: z.string().max(600).describe('One line on why, for the person deciding.'),
          }),
          execute(input, ctx) {
            return proposeShifts(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        propose_schedule_review: defineTool({
          description:
            "Propose confirming (making live) or dropping parts of the week's open draft: acceptAll for the whole draft, acceptDays for every item on some days, accept and reject for single items by the refs get_schedule_draft returned. It is shown with Apply and Dismiss; nothing goes live and nobody is told until the person presses Apply, and then each person hears about their shifts as if it were confirmed on the board. Read the draft with get_schedule_draft first. Only for people who manage the schedule.",
          inputSchema: z.object({
            weekStart: dateString.describe('Monday of the week.'),
            acceptAll: z.boolean().optional().describe('Confirm the whole draft at once.'),
            acceptDays: z
              .array(dateString)
              .max(7)
              .optional()
              .describe('Confirm every draft item on these days.'),
            accept: z
              .array(z.string().max(60))
              .max(100)
              .optional()
              .describe('Item refs to confirm, from get_schedule_draft.'),
            reject: z
              .array(z.string().max(60))
              .max(100)
              .optional()
              .describe('Item refs to drop from the draft, from get_schedule_draft.'),
            rationale: z.string().max(600).describe('One line on what this confirms, for the person deciding.'),
          }),
          execute(input, ctx) {
            return proposeScheduleReview(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        propose_shift_crew: defineTool({
          description:
            "Propose changes to who is on live (confirmed) shifts on the staff schedule (/admin/schedule), applied together when the person presses Apply. Each change names a shift by its shiftId from get_shifts and a person by name, and is one of: add (put them on; hours default to the shift's usual hours; duties and a note optional), update (their hours, their duties, or their note on that shift), remove (take them off), replace (`with` takes over the person's hours and duties, and the person comes off only once the other is on). duties is always the whole set the person should hold on that shift afterwards, by duty name or key from get_duties: to add one, send the ones they hold (the crew in get_shifts) plus the new one; [] clears them. A duty that needs training can only go to someone trained on it. Each person is told about their own shift as if it were changed on the board. Read get_shifts first (who: \"everyone\") so the ids and the crew are current. Not for shifts still in a draft (propose_schedule_review, revise_schedule_draft). Only for people who manage the schedule.",
          inputSchema: z.object({
            changes: z
              .array(
                z.object({
                  op: z.enum(['add', 'update', 'remove', 'replace']),
                  shiftId: z.string().uuid().describe('The shift, from get_shifts.'),
                  person: z
                    .string()
                    .min(1)
                    .max(100)
                    .describe('Who the change is about, by name ("me" for the asker). For replace: who comes off.'),
                  with: z
                    .string()
                    .max(100)
                    .optional()
                    .describe('replace only: who takes the shift over, by name.'),
                  startsAt: z.string().max(5).optional().describe('24-hour HH:MM they arrive.'),
                  endsAt: z.string().max(5).optional().describe('24-hour HH:MM they leave.'),
                  duties: z
                    .array(z.string().max(80))
                    .max(12)
                    .optional()
                    .describe('The whole set of duties they hold afterwards, by name or key; omit to leave them (replace: to hand over the same ones).'),
                  notes: z
                    .string()
                    .max(500)
                    .nullable()
                    .optional()
                    .describe('A note for this person on this shift; null clears it.'),
                })
              )
              .min(1)
              .max(30),
            rationale: z.string().max(600).describe('One line on what this changes, for the person deciding.'),
          }),
          execute(input, ctx) {
            return proposeShiftCrew(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        propose_request_decisions: defineTool({
          description:
            "Propose decisions on requests on the staff schedule, applied together when the person presses Apply. Each names a request by its type and id from get_schedule_requests, and an action. shift (someone asking to work a shift) and hours (someone asking to change their hours): approve or deny, for schedule managers, with an optional note the requester is sent; or withdraw, for the person who asked (or a manager). sub (someone asking for cover): claim, which puts the person in this conversation on the shift in the requester's place, or cancel, for the requester or a manager (the requester stays on the shift). swap (an offer on a sub request): accept, only for the person who asked for the sub; decline, for them or a manager; withdraw, only for the person who offered. Approving a shift request puts the person on the shift; approving an hours change moves their hours; everyone involved is told as if it were done on the board. To put somebody else on a shift that is up for a sub, a manager uses propose_shift_crew (replace) and cancels the sub request. Read get_schedule_requests first so the ids and statuses are current.",
          inputSchema: z.object({
            decisions: z
              .array(
                z.object({
                  type: z.enum(['shift', 'hours', 'sub', 'swap']),
                  id: z.string().uuid().describe('The request id, from get_schedule_requests.'),
                  action: z.enum(['approve', 'deny', 'withdraw', 'claim', 'cancel', 'accept', 'decline']),
                  note: z
                    .string()
                    .max(500)
                    .optional()
                    .describe('approve or deny only: the reason, sent to the requester.'),
                })
              )
              .min(1)
              .max(30),
            rationale: z.string().max(600).describe('One line on what this decides, for the person deciding.'),
          }),
          execute(input, ctx) {
            return proposeRequestDecisions(scopeOf(ctx), ctx.session?.id ?? null, input);
          },
        }),
        propose_availability: defineTool({
          description:
            "Propose time off and shift preferences (/admin/schedule/availability), applied together when the person presses Apply. Each change is one of: addTimeOff (a day or a date range with startDate and endDate, or a weekly pattern with daysOfWeek and optional startDate/endDate bounds; all day unless startsAt and endsAt are given; a note; emergency for illness or a family emergency), updateTimeOff (by id from get_availability; only what is given changes), removeTimeOff (by id), setPreferences (targetHours per week, minShifts / preferredShifts / maxShifts per week, schedulingNotes in the person's own words; null clears one). Time off is not a request: it is on file as soon as it is applied, and it does not take anyone off a shift they are already on (say so when it overlaps one; a sub request or a manager does that). person defaults to the asker; only schedule managers may name someone else. Read get_availability first when changing or removing an entry, or when adding one that may already be there.",
          inputSchema: z.object({
            changes: z
              .array(
                z.discriminatedUnion('op', [
                  z.object({
                    op: z.literal('addTimeOff'),
                    person: z.string().max(100).optional().describe('Default "me". A name only for schedule managers.'),
                    startDate: dateString.optional().describe('The day, or the first day. For a weekly pattern: when it starts, if it has a start.'),
                    endDate: dateString.optional().describe('The last day, inclusive; omit for a single day. For a weekly pattern: when it ends, if it does.'),
                    daysOfWeek: z
                      .array(z.string().max(12))
                      .max(7)
                      .optional()
                      .describe('Weekday names; makes it a weekly pattern ("every Tuesday").'),
                    startsAt: z.string().max(5).optional().describe('24-hour HH:MM; with endsAt, for part of the day.'),
                    endsAt: z.string().max(5).optional(),
                    note: z.string().max(500).optional(),
                    emergency: z.boolean().optional(),
                  }),
                  z.object({
                    op: z.literal('updateTimeOff'),
                    id: z.string().uuid().describe('The entry, from get_availability.'),
                    startDate: dateString.nullable().optional(),
                    endDate: dateString.nullable().optional(),
                    daysOfWeek: z.array(z.string().max(12)).max(7).optional(),
                    startsAt: z.string().max(5).nullable().optional().describe('null (with endsAt null) makes it all day.'),
                    endsAt: z.string().max(5).nullable().optional(),
                    note: z.string().max(500).optional().describe('"" clears it.'),
                    emergency: z.boolean().optional(),
                  }),
                  z.object({
                    op: z.literal('removeTimeOff'),
                    id: z.string().uuid().describe('The entry, from get_availability.'),
                  }),
                  z.object({
                    op: z.literal('setPreferences'),
                    person: z.string().max(100).optional().describe('Default "me". A name only for schedule managers.'),
                    targetHours: z.number().positive().max(168).nullable().optional(),
                    minShifts: z.number().int().min(0).max(14).nullable().optional(),
                    preferredShifts: z.number().int().min(1).max(14).nullable().optional(),
                    maxShifts: z.number().int().min(1).max(14).nullable().optional(),
                    schedulingNotes: z.string().max(1000).nullable().optional(),
                  }),
                ])
              )
              .min(1)
              .max(30),
            rationale: z.string().max(600).describe('One line on what this changes, for the person deciding.'),
          }),
          execute(input, ctx) {
            return proposeAvailability(scopeOf(ctx), ctx.session?.id ?? null, input);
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
        delegate: defineTool({
          description:
            'Hand self-contained parts of a question to helpers that work at the same time, each on a model you pick, and get their reports back together. Only when splitting makes the answer better or clearly faster: several separate things to research, or a lot to read and boil down. Not for anything a few lookups of your own would settle. Helpers only read, see nothing of this conversation, and work either in Pyre\'s records or on the web. Put every part in one call.',
          inputSchema: delegateInput,
          execute(input, ctx) {
            const sessionId = ctx.session?.id ?? null;
            return delegate(input.tasks, {
              scope: scopeOf(ctx),
              ceiling: intelligenceOf(ctx.session?.auth),
              today: new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }),
              signal: ctx.abortSignal,
              webTools: (signal) =>
                webHelperTools({
                  known: sessionKnownUrls(sessionId),
                  asked: () => askedUrls(sessionId),
                  page: async (url) =>
                    (await webFetch.execute({ url, format: 'markdown' }, ctx)) as FetchedPage,
                  signal,
                }),
              onUsage: async (index, task, model, usage) => {
                if (!sessionId || !ctx.session?.turn) return;
                await auditModelCall(sessionId, ctx.session.turn.id, {
                  key: `helper:${ctx.callId}:${index}`,
                  model,
                  helper: task.title,
                  usage,
                });
              },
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
        propose_board: defineTool({
          description:
            "Propose a new board: its name, columns (default To do, Doing, Done, Dropped), the goal it serves (an existing goal's id that has no board yet, or a new goal with a title and target date), and up to 15 starting cards. Only for people whose get_goals_and_boards says canManageBoards. Applied only when the person presses Apply.",
          inputSchema: z.object({
            name: z.string().min(1).max(80),
            description: z.string().max(500).optional(),
            cardNoun: z
              .string()
              .max(30)
              .optional()
              .describe('What one card is called: "task" (default), "lead", "event".'),
            columns: z
              .array(
                z.object({
                  label: z.string().min(1).max(40),
                  kind: z.enum(['open', 'done', 'dropped']),
                })
              )
              .min(2)
              .max(12)
              .optional(),
            goalId: z.string().uuid().optional(),
            goal: z
              .object({
                title: z.string().min(1).max(200),
                description: z.string().max(2000).optional(),
                targetDate: dateString.optional(),
                status: z.enum(['planned', 'active']).optional(),
              })
              .optional(),
            cards: z
              .array(
                z.object({
                  title: z.string().min(1).max(200),
                  notes: z.string().max(2000).optional(),
                  column: z.string().max(40).optional(),
                  dueDate: dateString.optional(),
                  repeat: repeatRule.optional(),
                  assignees: z.array(z.string().max(120)).max(10).optional(),
                })
              )
              .max(15)
              .optional(),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board.create', input);
          },
        }),
        propose_kpi_measurement: defineTool({
          description:
            'Propose a new current value for a goal\'s KPI, when the person tells you the number ("we\'re at 140 members"). Never guess a number. Applied only when they press Apply.',
          inputSchema: z.object({
            kpiId: z.string().uuid().describe('The KPI id from get_goals_and_boards.'),
            value: z.number(),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'goal_kpi.measure', input);
          },
        }),
        propose_board_sections: defineTool({
          description:
            'Propose changes to the sections on the goals and boards index (/admin/boards): new sections, renamed sections, and boards moved into a section or out of every section. Moves name the section by name, so a move can go into a section created in the same proposal. get_goals_and_boards lists the sections and each board\'s section. Only for people whose get_goals_and_boards says canManageBoards. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            createSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Names of new sections, added after the existing ones.'),
            renameSections: z
              .array(
                z.object({
                  section: z.string().min(1).max(60).describe('The section as it is named now.'),
                  name: z.string().min(1).max(60).describe('Its new name.'),
                })
              )
              .max(20)
              .optional(),
            moves: z
              .array(
                z.object({
                  board: z.string().min(1).max(60).describe('The board slug.'),
                  section: z
                    .string()
                    .min(1)
                    .max(60)
                    .nullable()
                    .describe('The section to file it under, by name; null takes it out of every section.'),
                })
              )
              .max(40)
              .optional(),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board_section.change', input);
          },
        }),
        propose_newsletter_sections: defineTool({
          description:
            'Propose arranging the newsletters page (/admin/newsletters): new, renamed or removed sections, the order of the sections, and which issues sit in each section and in what order. Read get_newsletters first: its arrangement is the page as it is. Name sections by name, so issues can go into a section made in the same proposal. Send every change in one call. It only files the issues, sent or not; their words and sending are untouched. Only for people with the Newsletters page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            createSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Names of new sections, added after the existing ones.'),
            renameSections: z
              .array(
                z.object({
                  section: z.string().min(1).max(60).describe('The section as it is named now.'),
                  name: z.string().min(1).max(60).describe('Its new name.'),
                })
              )
              .max(20)
              .optional(),
            place: z
              .array(
                z.object({
                  section: z
                    .string()
                    .min(1)
                    .max(60)
                    .nullable()
                    .describe('The section, by name; null for no section.'),
                  newsletters: z
                    .array(z.string().uuid())
                    .min(1)
                    .max(100)
                    .describe(
                      'Issue ids in the order they should come. They go to the top of the section; any others already there follow, so list the whole section to set its full order.'
                    ),
                })
              )
              .max(20)
              .optional(),
            sectionOrder: z
              .array(z.string().min(1).max(60))
              .max(50)
              .optional()
              .describe('Section names top to bottom; any left out follow in their present order.'),
            removeSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Sections to delete. Only empty ones: place their issues elsewhere in the same call.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'newsletter_section.change', input);
          },
        }),
        propose_journey_sections: defineTool({
          description:
            'Propose arranging the journeys page (/admin/journeys): new, renamed or removed sections, the order of the sections, and which journeys sit in each section and in what order. Read get_journeys first: its arrangement is the page as it is. Name sections by name, so journeys can go into a section made in the same proposal. Send every change in one call. It only files the journeys: none is edited, turned on or turned off. Only for people with the Journeys page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            createSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Names of new sections, added after the existing ones.'),
            renameSections: z
              .array(
                z.object({
                  section: z.string().min(1).max(60).describe('The section as it is named now.'),
                  name: z.string().min(1).max(60).describe('Its new name.'),
                })
              )
              .max(20)
              .optional(),
            place: z
              .array(
                z.object({
                  section: z
                    .string()
                    .min(1)
                    .max(60)
                    .nullable()
                    .describe('The section, by name; null for no section.'),
                  journeys: z
                    .array(z.string().min(1).max(80))
                    .min(1)
                    .max(100)
                    .describe(
                      'Journey ids in the order they should come. They go to the top of the section; any others already there follow, so list the whole section to set its full order.'
                    ),
                })
              )
              .max(20)
              .optional(),
            sectionOrder: z
              .array(z.string().min(1).max(60))
              .max(50)
              .optional()
              .describe('Section names top to bottom; any left out follow in their present order.'),
            removeSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Sections to delete. Only empty ones: place their journeys (archived ones too) elsewhere in the same call.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'journey_section.change', input);
          },
        }),
        propose_template_sections: defineTool({
          description:
            'Propose arranging the email templates page (/admin/email-templates): new, renamed or removed sections, the order of the sections, and which templates sit in each section and in what order. Read get_email_templates first: its arrangement is the page as it is. Name sections by name, so templates can go into a section made in the same proposal. Send every change in one call. It only files the templates: no email changes, and none goes live or stops. Only for people with the Email Templates page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            createSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Names of new sections, added after the existing ones.'),
            renameSections: z
              .array(
                z.object({
                  section: z.string().min(1).max(60).describe('The section as it is named now.'),
                  name: z.string().min(1).max(60).describe('Its new name.'),
                })
              )
              .max(20)
              .optional(),
            place: z
              .array(
                z.object({
                  section: z
                    .string()
                    .min(1)
                    .max(60)
                    .nullable()
                    .describe('The section, by name; null for no section.'),
                  templates: z
                    .array(z.string().min(1).max(80))
                    .min(1)
                    .max(100)
                    .describe(
                      'Template ids (a key for an email the app sends, the id for a team template) in the order they should come. They go to the top of the section; any others already there follow, so list the whole section to set its full order.'
                    ),
                })
              )
              .max(20)
              .optional(),
            sectionOrder: z
              .array(z.string().min(1).max(60))
              .max(50)
              .optional()
              .describe('Section names top to bottom; any left out follow in their present order.'),
            removeSections: z
              .array(z.string().min(1).max(60))
              .max(20)
              .optional()
              .describe('Sections to delete. Only empty ones: place their templates elsewhere in the same call.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'email_template_section.change', input);
          },
        }),
        propose_new_template: defineTool({
          description:
            'Propose a new template on /admin/email-templates: a starting point staff can begin a newsletter or a journey email from ("save this as a template", "make me a template for event announcements"). It never sends by itself. Give its name, what it is for, and its content ({ type: "blocks", subject, preview, background, blocks }); read a team template, a newsletter or a journey step first and follow its shape. Blocks: heading, paragraph (markdown), list, button { label, url }, image (only Pyre photos or images already used), event { eventId from get_email_events }, or event { tags: ["Special Event"], limit: 3 } for the next few with a tag (each one\'s picture, title, date, description and Book button, from Momence), divider. Sign off with a paragraph (signoff blocks in older emails are retired: keep them, never add one). Only {{firstName|there}} can be filled in, and the {{event...}} fields when there is an event block. Two other formats: format: "plain" sends the words alone, exactly as typed (one paragraph block, no markdown, full links); format: "html" sends html, a whole email you write as HTML with inline styles, in place of the blocks (blocks: []). Only for people with the Email Templates page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            name: z.string().min(1).max(80),
            description: z
              .string()
              .max(300)
              .optional()
              .describe('What it is for, in a sentence: shown on its card, never in the email.'),
            content: z.record(z.string(), z.unknown()),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'email_template.create', input);
          },
        }),
        propose_template_change: defineTool({
          description:
            'Propose changing a template on /admin/email-templates: the name, content or description of one the team made (teamTemplates in get_email_templates), or the description on the card of an email the app sends. Send only what changes. For new content, read the template first with its id as key, then send its WHOLE content back with your change made and the updatedAt it returned as baseUpdatedAt. Newsletters and journey emails already started from it keep their words. It cannot change the words of an email the app sends: that is suggest_template_edit. Only for people with the Email Templates page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            template: z
              .string()
              .min(1)
              .max(60)
              .describe('The id of a team template, or the key of an email the app sends.'),
            name: z.string().min(1).max(80).optional(),
            description: z
              .string()
              .max(300)
              .optional()
              .describe('What it is for, in a sentence. Empty goes back to the one it came with.'),
            content: z
              .record(z.string(), z.unknown())
              .optional()
              .describe('The whole content from get_email_templates, with the change made.'),
            baseUpdatedAt: z
              .string()
              .max(60)
              .optional()
              .describe('The updatedAt get_email_templates returned; needed with content.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'email_template.change', input);
          },
        }),
        propose_new_subscribers: defineTool({
          description:
            'Propose adding people to the mailing list (/admin/subscribers), up to 20 at once. Each gets the welcome email when it is applied, so only people the person says asked to join. Refused for someone already on it, and for anyone who opted out or whose email bounced. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            people: z
              .array(
                z.object({
                  email: z.string().max(320),
                  firstName: z.string().max(100).optional(),
                  lastName: z.string().max(100).optional(),
                  phone: z.string().max(40).optional(),
                }),
              )
              .min(1)
              .max(20),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'subscriber.add', input);
          },
        }),
        propose_subscriber_change: defineTool({
          description:
            'Propose adding or removing the team\'s own tags on people on the mailing list ("tag everyone who clicked last month as warm"), or, for an admin, correcting one person\'s name or phone number. Say who with exactly one of people (their emails, from get_subscribers), segment (everyone in it now) or rules (everyone who matches now). It tags who matches today, not whoever matches later: for a group that keeps itself up to date, make a segment. These tags are ours, not Momence\'s, and nothing changes in Momence. An email address cannot be changed. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            people: z.array(z.string().max(320)).min(1).max(100).optional().describe('Their email addresses.'),
            segment: z.string().max(80).optional().describe('A segment by name or id.'),
            rules: z.object({
              sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
              tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
              withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
              joinedWithinDays: z.number().int().min(1).max(3650).optional(),
              joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
              clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
              notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
            }).optional(),
            addTags: z.array(z.string().min(1).max(60)).max(20).optional().describe('Kept in lower case.'),
            removeTags: z.array(z.string().min(1).max(60)).max(20).optional(),
            firstName: z.string().max(100).optional().describe('One person, admins only. Empty clears it.'),
            lastName: z.string().max(100).optional(),
            phone: z.string().max(40).optional(),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'subscriber.change', input);
          },
        }),
        propose_unsubscribe: defineTool({
          description:
            'Propose unsubscribing people from Pyre\'s newsletters and journeys, up to 20 at once, when they asked to stop ("Sam emailed to be taken off the list"). It cannot be undone from the dashboard. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            people: z.array(z.string().max(320)).min(1).max(20).describe('Their email addresses, from get_subscribers.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'subscriber.unsubscribe', input);
          },
        }),
        propose_new_segment: defineTool({
          description:
            'Propose a new segment of the mailing list (/admin/segments), which a newsletter can go to: everyone who matches ALL of its rules, kept up to date by itself, plus anyone added by hand. Give rules, people, or both. Read get_segments first for the tags and sources there are, and count the rules there. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            name: z.string().min(1).max(60),
            rules: z.object({
              sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
              tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
              withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
              joinedWithinDays: z.number().int().min(1).max(3650).optional(),
              joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
              clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
              notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
            }).optional(),
            people: z.array(z.string().max(320)).min(1).max(100).optional().describe('Emails of subscribers to add by hand.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'segment.create', input);
          },
        }),
        propose_segment_change: defineTool({
          description:
            'Propose renaming a segment, changing its rules, or changing who is added to it by hand. rules replaces ALL of its rules: read get_segments and send them back with the change made. Removing someone by hand does not take out a person the rules match. Its rules and people cannot change while a newsletter is scheduled to it. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            segment: z.string().min(1).max(80).describe('Its name or id.'),
            name: z.string().min(1).max(60).optional(),
            rules: z.object({
              sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
              tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
              withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
              joinedWithinDays: z.number().int().min(1).max(3650).optional(),
              joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
              clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
              notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
            }).optional(),
            addPeople: z.array(z.string().max(320)).min(1).max(100).optional().describe('Emails of subscribers.'),
            removePeople: z.array(z.string().max(320)).min(1).max(100).optional(),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'segment.change', input);
          },
        }),
        propose_segment_removal: defineTool({
          description:
            'Propose deleting a segment. The people in it stay on the mailing list. Refused while a newsletter still needs it. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
          inputSchema: z.object({
            segment: z.string().min(1).max(80).describe('Its name or id.'),
            rationale: z.string().max(600),
          }),
          execute(input, ctx) {
            return propose(scopeOf(ctx), ctx.session?.id ?? null, 'segment.remove', input);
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
        get_messages: defineTool({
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
        read_message: defineTool({
          description:
            "One admin message in full: its title, its body markdown exactly as stored, its audience, and its url. Read before quoting a message or suggesting new wording for it.",
          inputSchema: z.object({
            id: z.string().uuid().describe('The message id from get_messages.'),
          }),
          execute(input, ctx) {
            return readMessage(scopeOf(ctx), input.id, ctx.abortSignal);
          },
        }),
        suggest_sop_edit: defineTool({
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
        suggest_new_sop: defineTool({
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
        suggest_message: defineTool({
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
        suggest_message_edit: defineTool({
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
        suggest_journey_edit: defineTool({
          description:
            'Suggest a change to an email journey: subjects, email wording, timing, steps, skip and exit rules, trigger, or its name. Read it with read_journey first, then send its WHOLE definition back with your change made, plus the revision read_journey returned. Keep every step key as it is; to drop a step set archived: true rather than removing it; a new step needs a new key. Merge fields: only the ones the journey already uses or the editor offers ({{firstName|there}} with a fallback). To feature an event, add an event block { type: "event", eventId } with an id from get_email_events, or { type: "event", tags: ["Special Event"], limit: 3 } for whatever is next with that tag when it sends. Filed for review and shown step by step; saved as a new revision only when approved, and never turns the journey on or off. If it comes back saying the journey moved on, read it again and redo the change on the new version.',
          inputSchema: z.object({
            journeyId: z.string().min(2).max(48).describe('The journey id from read_journey.'),
            baseRevision: z.number().int().min(1).describe('The revision read_journey returned.'),
            name: z.string().max(80).optional().describe('A new name, only if renaming.'),
            definition: z
              .record(z.string(), z.unknown())
              .describe('The whole definition from read_journey, with the change made.'),
            note: z.string().max(300).optional().describe('What changed, in a few words (saved with the revision).'),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'journey.edit', input);
          },
        }),
        suggest_template_edit: defineTool({
          description:
            'Suggest new wording for one of the app\'s emails whose words are in the database (get_email_templates lists them as wordsIn database): its subject, preview line (preheader) or blocks. Read it with get_email_templates and its key first, then send its WHOLE doc back with your change made, plus the revision it returned. Use only the fields it lists, as {{field}} or {{field|fallback}}; words that depend on a field go in {{#if field}}...{{else}}...{{/if}}. Keep every slot block ({ "type": "slot", "name": ... }) that is required: those draw the booking details, shift lists and other coded sections. Discount amounts and terms must match the Momence Price Rules; never change what a discount is. Filed for review; saved as a new revision only when approved (staff emails by an admin), and whether the email is live does not change. If it comes back saying the email moved on, read it again and redo the change on the new version.',
          inputSchema: z.object({
            key: z.string().min(2).max(60).describe('The template key from get_email_templates.'),
            baseRevision: z.number().int().min(1).describe('The revision get_email_templates returned.'),
            doc: z
              .record(z.string(), z.unknown())
              .describe('The whole doc from get_email_templates ({ subject, preheader, content: { background, blocks } }), with the change made.'),
            note: z.string().max(300).optional().describe('What changed, in a few words (saved with the revision).'),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'email_template.edit', input);
          },
        }),
        suggest_new_journey: defineTool({
          description:
            'Suggest a new email journey: an id (2-48 lowercase letters, numbers and dashes), a name, and a whole definition in the same shape read_journey returns — description, trigger ({ type: "session-booked" | "purchased" | "mailing-list-joined" | "sweep" | "manual", ...its options }), enrollIf, exitIf, reentry, steps (each { key, name, timing: { anchor, offsetHours }, content: { type: "blocks", subject, preview, blocks } }). Read a similar journey first and follow its shape. Approving creates it switched off and in test mode: nobody is emailed until someone turns it on. For people who join the mailing list, most are not Momence customers yet: write steps that read well with no Momence merge fields. A step can feature the next few events with a tag, looked up when it sends, with a block { type: "event", tags: ["Special Event"], limit: 3 }, or one event with { type: "event", eventId } (tags and ids from get_email_events). Two other formats: format: "plain" sends the words alone, exactly as typed (one paragraph block, no markdown, full links); format: "html" sends html, a whole email you write as HTML with inline styles, in place of the blocks (blocks: []).',
          inputSchema: z.object({
            id: z.string().min(2).max(48),
            name: z.string().min(1).max(80),
            definition: z.record(z.string(), z.unknown()).describe('The whole journey definition.'),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'journey.create', input);
          },
        }),
        suggest_newsletter_edit: defineTool({
          description:
            'Suggest new content for a newsletter draft: its subject, preview line, blocks, campaign slug or list. Read it with read_newsletter first, then send its WHOLE content back with your change made, plus the updatedAt read_newsletter returned. Only a draft can change. A newsletter fills in only {{firstName}}, always with a fallback ({{firstName|there}}), never inside a link; the unsubscribe link and postal address are added for you. Keep its format unless asked: "plain" is text alone, "html" sends the html field in place of the blocks. Filed for review; saved on the draft only when approved, and never sent: an admin sends it from its page.',
          inputSchema: z.object({
            newsletterId: z.string().uuid().describe('The issue id from read_newsletter.'),
            baseUpdatedAt: z.string().min(1).max(40).describe('The updatedAt read_newsletter returned.'),
            campaign: z.string().min(1).max(64).describe('The campaign slug (keep it unless asked).'),
            list: z
              .enum(['newsletter', 'volunteer', 'segment'])
              .describe('The list read_newsletter returned, unless asked to change it. A draft for a segment stays with that segment: only its page can change that.'),
            content: z
              .record(z.string(), z.unknown())
              .describe('The whole content from read_newsletter ({ type: "blocks", subject, preview, background, blocks }), changed.'),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'newsletter.edit', input);
          },
        }),
        suggest_new_newsletter: defineTool({
          description:
            'Suggest a new newsletter draft: a campaign slug (newsletter-YYYY-MM for the monthly issue), the list (newsletter, or volunteer), and its content ({ type: "blocks", subject, preview, background, blocks }); read a past issue with read_newsletter and follow its shape. Blocks: heading, paragraph (markdown), list, button { label, url }, image (only Pyre photos or images already used), event { eventId from get_email_events }, or event { tags: ["Special Event"], limit: 3 } for the next few with a tag (each one\'s picture, title, date, description and Book button, from Momence), divider. Sign off with a paragraph (signoff blocks in older emails are retired: keep them, never add one). Only {{firstName|there}} can be filled in, and the {{event...}} fields when there is an event block. Two other formats: format: "plain" sends the words alone, exactly as typed (one paragraph block, no markdown, full links); format: "html" sends html, a whole email you write as HTML with inline styles, in place of the blocks (blocks: []). Approving saves a draft; it is never sent from here. Its campaign is created in the Campaigns tool when an admin sends or schedules it, so do not suggest that campaign separately.',
          inputSchema: z.object({
            campaign: z.string().min(1).max(64),
            list: z.enum(['newsletter', 'volunteer']).optional(),
            content: z.record(z.string(), z.unknown()),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'newsletter.create', input);
          },
        }),
        suggest_new_campaign: defineTool({
          description:
            'Suggest a new campaign in the Campaigns tool, and optionally the placement links to generate on it. fields: { name, type (event | sale | newsletter | launch | evergreen | other), destination: { kind: home | events | linktree | event | blog | partner | custom, value }, startsAt, endsAt (YYYY-MM-DD or ""), notes, goals: [{ metric, target }] }. links: [{ placementKey, variant?, sourceOverride?, label? }] using placement keys get_campaigns shows on existing links. The slug comes from the name and never changes. Approving creates it; check get_campaigns first that a campaign like it does not already exist.',
          inputSchema: z.object({
            fields: z.record(z.string(), z.unknown()),
            links: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'campaign.create', input);
          },
        }),
        suggest_campaign_edit: defineTool({
          description:
            'Suggest changes to a campaign: only the fields that change (name, type, destination, startsAt, endsAt, notes, goals, or status "archived"), and/or new placement links (addLinks). Read it with get_campaigns (campaign: its name) first and pass its updatedAt as baseUpdatedAt. The slug never changes. Filed for review; applied only when approved.',
          inputSchema: z.object({
            campaignId: z.string().min(1).max(80),
            baseUpdatedAt: z.number().int().optional().describe('The campaign updatedAt get_campaigns returned.'),
            changes: z.record(z.string(), z.unknown()).optional(),
            addLinks: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
            rationale: z.string().min(1).max(600),
          }),
          execute(input, ctx) {
            return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'campaign.edit', { changes: {}, addLinks: [], ...input });
          },
        }),
        send_email: defineTool({
          description:
            'Send an internal email now, from Pyre Agent on behalf of this person (replies go to them): a digest of shift notes, a re-order list from the inventory, a heads-up to the team. Only people on the staff roster can receive it — "me" (this person), "admins", "shift leads", "everyone", or a person by full display name (a first name works when only one person has it); any other recipient refuses the whole email, and the error lists the roster. Gather and check everything first, then send once, with the finished content: the body is markdown, links to dashboard pages may be relative (/admin/inventory). By default it goes out in the branded Pyre layout; set plain: true when the person asks for plain text, no template or no formatting, and the body is then sent exactly as written, as text alone, so write it without markdown. In a live conversation, send only when the person asked for an email and has seen the recipients, subject and body, or told you exactly what to send; in a routine run, send when the routine asks for an email. The result names who it reached and who it did not, and why.',
          inputSchema: z.object({
            to: z
              .array(z.string().min(1).max(120))
              .min(1)
              .max(40)
              .describe('Recipients: "me", "admins", "shift leads", "everyone", or staff display names.'),
            subject: z.string().min(1).max(150).describe('One line, specific: "Re-order list — week of Nov 30".'),
            bodyMd: z
              .string()
              .min(1)
              .max(20000)
              .describe('The email body in markdown: short paragraphs, bullets or a table, links to the dashboard pages it draws on. With plain: true, plain text instead: no markdown syntax, links as bare paths or URLs.'),
            plain: z
              .boolean()
              .optional()
              .describe('true = a plain-text email with no branded template: the body alone, exactly as written. Only when asked for; default is the branded layout.'),
          }),
          execute(input, ctx) {
            return sendEmail(scopeOf(ctx), ctx.session?.id ?? null, routineRunOf(ctx.session?.auth), input);
          },
        }),
        send_push: defineTool({
          description:
            'Send this person a push notification now: a short heads-up from Pyre Agent that lands in their notification inbox (the bell) and pops up on every phone or computer they turned push notifications on for. Only ever to this person (in a routine, its owner; on a task, whoever gave it to you) — never anyone else; for the team, use send_email. Use it when they ask to be alerted, pinged, notified or told on their phone ("push me who is on today", "let me know when it is done"), and in a routine whose request asks for a push or notification. Keep it short: a title that says the news, a line or two of text, and a link (url) to the dashboard page with the detail. Send once per thing to say. The result says whether it reached their inbox and how many devices it was pushed to; when it did not push (no device with push on, push switched off for Pyre Agent alerts, or alerts switched off altogether), tell them what the result says.',
          inputSchema: z.object({
            title: z.string().min(1).max(120).describe('The news in one short line: "3 items are low on stock".'),
            body: z
              .string()
              .max(300)
              .optional()
              .describe('A line or two of plain text under the title. No markdown.'),
            url: z
              .string()
              .max(500)
              .optional()
              .describe('The dashboard page that opens when they tap it: a url another tool returned, or a path such as /admin/inventory.'),
          }),
          execute(input, ctx) {
            return sendPush(scopeOf(ctx), ctx.session?.id ?? null, input);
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
        propose_inventory_update: defineTool({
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
        suggest_inventory_changes: defineTool({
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
        get_inventory_orders: defineTool({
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
        propose_inventory_order: defineTool({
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
        propose_inventory_order_update: defineTool({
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
        propose_inventory_order_receipt: defineTool({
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
        propose_inventory_item: defineTool({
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
      };
    },
  },
});
