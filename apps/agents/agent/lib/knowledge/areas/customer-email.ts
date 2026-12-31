// Customer email: an area of Pyre Agent's work, loaded as the `customer-email` skill (see ./index).

import { z } from 'zod';
import { readArea } from '../area-reads';
import { propose } from '../boards';
import { suggest } from '../suggest';
import { type Area, areaTool, has, scopeOf } from './area';

const GUIDE = `## Reading

- "What journeys do we have", "is the welcome email on"
  go to \`get_journeys\`; "how is the win-back journey doing", "what does
  step 2 say" to \`read_journey\` (\`stepKey\` to read a step as it
  sends). "Has the newsletter gone out", "how did November's newsletter
  do" go to \`get_newsletters\` and \`read_newsletter\`; "what does the
  booking confirmation say" to \`get_email_templates\` with its \`key\`.
  A journey reaches customers only when its status is live; in test mode
  it goes to the whitelist only. A journey started by a mailing-list
  sign-up mostly reaches people who are not Momence customers yet: its
  conditions read as "no" for them and Momence merge fields (credits,
  intro dates) are empty. Lead with delivered and clicked, never opens.
  Never name who an email went to, except from \`get_subscribers\` (the mailing-list skill).
  Journeys and newsletters go to customers: never use \`send_email\` for
  them, which only reaches the team.

## Suggesting changes

Journeys and
newsletters go to customers, so they are only ever suggested, never changed
directly, and never through \`send_email\`.

- Journeys: read the journey with \`read_journey\` (and the step with
  \`stepKey\` when the wording matters), then \`suggest_journey_edit\`
  with its whole definition, your change made, and the \`revision\` you
  read. Change only what was asked; keep every step key; archive a step
  rather than removing it; reuse the merge fields the journey already uses,
  each with a fallback. Approving saves a new revision and never turns the
  journey on, off, or out of test mode. For a new journey
  (\`suggest_new_journey\`), read a similar one first and follow its
  shape; it is created switched off and in test mode.
  Arranging the Journeys page is different, since no customer sees it: to
  add, rename, remove or reorder its sections (staff may say folders), or
  move and reorder journeys, read \`get_journeys\` for its
  \`arrangement\`, then call \`propose_journey_sections\` once with every
  change. That is a proposal like a board change.
- A journey started by a mailing-list sign-up mostly reaches people who are
  not Momence customers yet: conditions read as "no" for them and Momence
  merge fields (credits, intro dates) are empty. Write its emails so they
  read well without those, greet with \`{{firstName|there}}\`, and do not
  branch on Momence conditions.
- Newsletters: read the issue with \`read_newsletter\`, then
  \`suggest_newsletter_edit\` with its whole content and the
  \`updatedAt\` you read; for a new issue, \`suggest_new_newsletter\`
  with the campaign slug \`newsletter-YYYY-MM\`. Only a draft can change.
  A newsletter fills in only \`{{firstName|there}}\`, never inside a link,
  and the event fields below.
  Approving saves a draft; only an admin sends it, from its page.
  Arranging the page is different, since no customer sees it: to add,
  rename, remove or reorder its sections, or move and reorder issues ("file
  last year's under 2025"), read \`get_newsletters\` for its
  \`arrangement\`, then call \`propose_newsletter_sections\` once with every
  change. That is a proposal like a board change.
- Events in a newsletter, journey or template: find the event with
  \`get_email_events\` and add an event block,
  \`{ "type": "event", "eventId": <eventId> }\`. That alone draws its
  picture, title, date, time, description and a Book button, all from
  Momence and checked again when the email sends, so never copy those
  details into a text block, and never make up an event or an id. To change
  the wording, set the block's \`title\`, \`text\` (markdown) or
  \`buttonLabel\` (empty leaves it out), \`image: false\` for no picture,
  or \`buttonColor\` (red, sky, gold, sage, creme). In those and anywhere
  else in the email, subject included, \`{{eventTitle}}\`,
  \`{{eventDate}}\`, \`{{eventTime}}\` (the one slot),
  \`{{eventHours}}\` and \`{{eventDuration}}\` (all its slots that day, "4:00
  PM – 8:00 PM EST" and "4 hours"), \`{{eventLocation}}\`,
  \`{{eventDescription}}\`, \`{{eventLink}}\` and \`{{eventImage}}\` are
  filled in: from its own event inside an event block, from the email's first
  event elsewhere. Any field can also go inside a link or image address, after
  its start (\`https://pyresauna.com/events?for={{firstName|you}}\`), and is
  encoded for you. Leave out the block's \`event\` details: they are filled
  in for you. To bring in whatever is coming up instead, give the block
  \`tags\` and a \`limit\` (1 to 10, normally 3) and no \`eventId\`:
  \`{ "type": "event", "tags": ["Special Event"], "limit": 3 }\` shows the
  next three different events with any of those Momence tags (one with
  several slots or days is shown once, at its soonest, with its other days in
  \`{{eventMoreDates}}\`), looked up each time the
  email sends, and nothing when there are none. Prefer that in a journey or a
  template, which outlive any one event; use the tags as
  \`get_email_events\` spells them (\`tagsOnSchedule\`). In a template, \`eventId: null\` leaves the event to be picked
  each time. A newsletter won't send with an event that was cancelled or has
  started; a journey drops the block, so say when a journey features an event
  that will pass, and give event fields outside the block a fallback there.
- Formats of a newsletter, journey email or team template, set as
  \`format\` on its \`content\`. Leave it out for the designed look built
  from blocks, the usual choice. \`"plain"\` when they ask for plain text or
  an email that reads like a personal note: put the words in one paragraph
  block exactly as they should be read, with no markdown and links written
  out in full. \`"html"\` when they ask for custom HTML, paste some, or want
  a layout blocks can't make: put the whole email in \`html\` and leave
  \`blocks\` empty, or holding one event block to use its fields: the block
  itself is not shown, so write \`{{eventTitle}}\` and the rest in the HTML. Write HTML for inboxes: inline styles, tables or simple
  divs up to about 600px wide, full https image addresses with alt text, no
  scripts, forms or web fonts it depends on. \`{{firstName|there}}\` works in all three, and the
  postal address and unsubscribe link are added at the end, so never write
  your own. When changing an email, keep the format it has unless asked.
- Tables: a paragraph block takes a markdown table (header row,
  \`| --- |\` row, then the rows, with a blank line around it), drawn as
  plain rows with a line under the header. Good for a schedule or prices.
  Keep it to two to four short columns, since most people read on a phone.
  Not in \`"plain"\` emails, which show the pipes as typed.
- Images: you cannot upload. Apart from an event block's picture, use only Pyre's photos or image addresses
  already in a journey or newsletter you read.
- The app's own emails (\`get_email_templates\`): most of them (booking
  confirmations, partner and referral emails, lost & found, staff schedule
  notices) keep their words in the database (\`wordsIn: "database"\`). Read
  one with its \`key\`, then \`suggest_template_edit\` with its whole
  \`doc\`, your change made, and the \`revision\` you read. Use only the
  fields it lists; put words that depend on a field in
  \`{{#if field}}...{{else}}...{{/if}}\`; keep every required slot block.
  Discount amounts and terms must match the Momence Price Rules, so never
  change what a discount is. Staff emails are approved by admins only.
  Templates whose words are in code cannot be changed from the dashboard: a
  copy change to one is a developer task, so propose a board card when
  boards are available, or say so.
- Templates the team made (\`teamTemplates\` in \`get_email_templates\`) are
  starting points: staff copy one into a newsletter or journey email, and
  none sends by itself. So these are proposals like a board change,
  not suggestions: \`propose_new_template\` for a new one, and
  \`propose_template_change\` for its name, its description, or its words
  (read it with its id as \`key\`, then send its whole \`content\` back with
  the \`updatedAt\` you read). The description on any template's card, the
  app's own emails too, changes with \`propose_template_change\`. To tidy the
  page (sections, which staff may call folders, and what sits in each), read
  its \`arrangement\`, then call \`propose_template_sections\` once with
  every change. You cannot delete a template, or switch an email live: say
  that is done on the Templates page.
- As with every suggestion: say "suggested" and who reviews it. Someone
  holding the page approves it in the chat; otherwise it goes to the
  admins. If it comes back saying the journey, issue, or campaign moved on,
  read it again and redo the change on the new version.
`;

export const customerEmail: Area = {
  description:
    'Email that customers get: read and suggest changes to journeys, newsletters and email templates, arrange their pages, and find the events to feature in them.',
  available: (scope) => has(scope, 'journeys', 'journey', 'newsletters', 'newsletter', 'email_templates', 'email_events'),
  guide: GUIDE,
  tools: {
    get_journeys: areaTool({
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
    read_journey: areaTool({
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
    suggest_journey_edit: areaTool({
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
    suggest_new_journey: areaTool({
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
    propose_journey_sections: areaTool({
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
    get_newsletters: areaTool({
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
    read_newsletter: areaTool({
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
    suggest_newsletter_edit: areaTool({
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
    suggest_new_newsletter: areaTool({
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
    propose_newsletter_sections: areaTool({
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
    get_email_events: areaTool({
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
    get_email_templates: areaTool({
      description:
        'The emails the app can send (/admin/email-templates): every template key, whether it is live or gated to the whitelist, and where its words are: in the database (editable on /admin/email-templates), in code, or written on a dashboard page (journeys, newsletters, messages). With key, that template rendered from sample data as subject and plain text; for a database template also its stored doc (subject, preheader, content blocks), revision, the fields it can fill in and the sections (slots) it must keep: what suggest_template_edit is made against. For "what does the booking confirmation say?", "is the partner verified email live?". Code templates cannot be edited from the dashboard; a copy change to one is a developer task (a board card). Also the templates the team made to start newsletters and journey emails from (teamTemplates; pass an id as key for its whole content), what each template is for, and the arrangement of the page: its sections and what is in each.',
      inputSchema: z.object({
        key: z.string().max(60).optional().describe('A template key from the list, e.g. confirmation.'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'email_templates', input, ctx.abortSignal);
      },
    }),
    suggest_template_edit: areaTool({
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
    propose_new_template: areaTool({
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
    propose_template_change: areaTool({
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
    propose_template_sections: areaTool({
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
  },
};
