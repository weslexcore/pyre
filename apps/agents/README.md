# pyre-agents

Vercel [Eve](https://eve.dev) app hosting Pyre's AI agents. One deployment,
two roles, chosen per session:

- the **staff-scheduling drafter** (the default), which reviews upcoming
  coverage shifts (synced from Momence by the integrations app), everyone's
  time off, hours, and history patterns, then drafts a week of assignments the
  admin reviews on `/admin/schedule` (approve week, ✓/✗ per item, or discard);
- the **knowledge assistant**, shown to staff as **Pyre Agent**, which
  answers staff questions ("What are the benefits of cold plunging?", "When
  was the left tub last shocked?", "When is my next shift?") from the SOP
  library, shift notes, the cold tub water log, incident reports, and the
  staff schedule, citing the dashboard pages it drew on — and, for people
  with boards, gives goal status updates and proposes boards, tasks, and task
  changes they apply from the chat. Staff reach it from `/admin/ask`.

Jev (TypeSafe AI's evaluation model) is not hosted here: it is an AI
Gateway model any app calls directly through `@pyre/jev`
(`packages/jev`). Shift note classification runs in the integrations app
(`@pyre/signals-core`). An agent tool that needs Jev imports `askJev` the
same way.

## Two roles in one Eve app

Eve builds one root agent per app, so the second agent is a *role* the same
deployment switches into: `agent/instructions/role.ts` and
`agent/tools/role_tools.ts` are dynamic resolvers that pick the system prompt
(`agent/lib/prompts/*`) and the tool set from the session's auth attributes
(`agent/lib/role.ts`). A request to `POST /eve/v1/session` carrying
`x-pyre-agent: knowledge` runs as the assistant; the channel
(`agent/channels/eve.ts`) stamps that, plus the asking staff member's access
as JSON from `x-pyre-knowledge-scope`, onto the session. Everything else —
cron schedules, the board's draft button, evals by default — is the
scheduler. The initiator decides for the life of a session, so a follow-up
can never flip a conversation to the other role, and a knowledge session
never sees `save_proposal`.

The chat's Intelligence choice rides on each message as
`x-pyre-intelligence` and picks the model for that turn: `low` is Haiku,
`medium` Sonnet, `high` Opus, all at low reasoning effort
(`agent/lib/models.ts`). A routine carries the model chosen for it. A message
without the header, such as a task comment, is answered by Sonnet. The audit log
keeps each turn's model (`knowledge_queries.model`) and what every model call
used (`knowledge_model_calls`, with the input read from and written to the
prompt cache), and `/admin/ask/log` compares the models' time
and cost.

A conversation is summarized once it reaches 250k tokens (`compaction` in
`agent/agent.ts`), because every call re-reads all of it. A routine's own run
gets to 500k (`contextWindowFor` in `agent/lib/models.ts`): it is one turn, so
the prompt cache holds and summarizing would cost more than it saves.

A conversation starts with the tools most questions need and a list of skills.
Each skill in `agent/lib/knowledge/areas` is one area of work (the schedule,
customer email, campaigns, …): its instructions and the definitions of its
tools, in one file. `load_skill` brings them in as a tool result and `use_tool`
runs the tools, so a conversation pays only for the areas it touches and the
prompt cache holds when it loads one. Changing the real tool list part way
through would write the whole conversation to the cache again. The audit log
and the chat record the tool itself, not `use_tool` (`calledTool` in
`agent/lib/knowledge/audit.ts`). A person's list leaves out the areas they
have no access to, and every tool still checks access itself.

For a question with separate parts, the agent can hand them to helpers with
`delegate` (the `helpers` skill; `agent/lib/knowledge/helpers.ts`): up to five bounded, read-only
tool loops that run side by side inside the tool call, each on the level the
agent picks, never above the message's own. They are not eve subagents, which
answer in a later turn; the chat, the audit log, routines and task replies all
take one turn to be one answer.

Both roles run with eve's optional built-in tools off (`defaultTools: false`
in `agent/agent.ts`: no sandbox, web, delegation, or question tools): the
scheduler works from
`get_week_context`, the assistant from the knowledge base, and document text
never gets a shell. The assistant's reach onto the web is its own pair of
tools (see "Web access" below), not eve's: a static `agent/tools/web_search.ts`
would hand the web to the scheduler and the suggester too.

### Looking at photos, video and files

Staff attach photos, video and documents to shift notes, tasks and lost and
found items, and the SOP library holds images and video. The assistant opens
one with `look_at_media` (a `mediaId` from `find_photos` or a shift note's
`attachments`); the integrations app's `media` read checks the person may see
it and hands back a two-minute signed link. The suggester opens the files on
its own note with `look_at_attachment` and is told to look at each before
suggesting. Both go through `agent/lib/media/look.ts`:

- JPEG, PNG, WebP and GIF up to 3 MB reach the model as the image itself (a
  tool-result content part, via `toModelOutput`);
- a PDF reaches it as its text, or as the PDF itself when it is a small scan;
- video, HEIC phone photos and larger images are watched by `VISION_MODEL`
  (a Gemini model with video input, through AI Gateway), and the model reads
  its description of what is seen, said and heard. Anything written (a count
  sheet, a log, a receipt) is copied out row by row rather than summed up.

The suggester turns what a file shows into suggestions like the note's words:
a count sheet into counts, a towel log into changes, a packing slip into
deliveries, damage into a card. Running items carry `recentChanges` in its
context so a log photographed twice is not counted twice. With automatic
suggestions on, a note with files is looked at whatever the classifier found
in its text, and again when a file is added to it.

### Knowledge assistant

```
/admin/sops/ask ──▶ POST /api/admin/knowledge-ask (integrations)
                        resolves the asker's scope: SOP role + email,
                        shift-notes / incidents (all | mine | none), water,
                        schedule, boards, inventory
                        │  x-pyre-agent: knowledge, x-pyre-knowledge-scope
                        ▼
                    POST {this app}/eve/v1/session
                        search_knowledge_base ─▶ knowledge_search() in Postgres
                        list_sops / read_sop ─▶ sops (grant-filtered)
                        get_water_log / get_shift_notes / read_incident
                        get_shifts ─▶ shifts, shift_assignments, staff (names only)
                        ▼
                    GET /api/admin/knowledge-ask?sessionId… streams the answer
```

- Retrieval is Postgres full-text search: `public.knowledge_search(...)`
  (migration `20260903100000_knowledge_search`) ranks SOP titles/bodies,
  shift-note bodies, incident narratives, and water-log notes with
  `ts_rank_cd`, returns `ts_headline` snippets, and applies the dashboard's
  visibility rules from the scope it is passed. The tool then finds the
  matching section of each SOP hit so links carry a `#section` anchor (the
  anchor scheme mirrors the dashboard's `headingId`).
- The tools re-derive the scope from the session's auth on every call, and
  incident reads never return the people fields (names, contact details).
- Links use `KNOWLEDGE_SITE_URL` (default `https://integrations.pyresauna.com`)
  as the dashboard origin; the Ask island makes them relative again so
  in-library links open in the peek modal.
- The read-only "not covered" answer is by design: the prompt
  (`agent/lib/prompts/knowledge.ts`) forbids filling gaps from general
  knowledge.
- **Access parity.** The assistant can only surface what the dashboard would
  show the same person: SOPs by the document's grants (admins everything,
  others by role or named email, archived hidden), shift notes all-or-own,
  incident reports all-or-own-filed with people fields withheld, the water
  log and the schedule by page grant. The scope comes from the integrations
  app's own access code, tools re-derive it from the session on every call,
  and the SQL function applies it row by row. `tests/access.test.ts` covers
  the agent-side rules.
- **Schedule.** `get_shifts` (`agent/lib/knowledge/schedule.ts`) reads
  shifts, assignments, and the roster directly for a date window and shapes
  them the way the board shows an employee: every shift with its crew by
  display name, the asker's own hours by week, their own pending shift
  requests, and open sub requests (which every teammate sees). The asker is
  the staff row matching the scope's email. Emails, pay rates, calendar
  tokens, Momence ids, other people's requests, and draft (proposal) rows
  never leave the database through it. The knowledge prompt gets today's
  Eastern date appended per turn so "last week" resolves to real dates.
  `tests/schedule.test.ts` pins the window and shaping logic.
- **The rest of the schedule, one slice per tool.** Beside `get_shifts`,
  five reads cover everything else on `/admin/schedule`, so a question pulls
  in only the slice it needs: `get_schedule_requests` (shift requests, sub
  requests, swap offers, hours changes — open or decided, with who decided
  and why), `get_availability` (time off, who is out day by day, and shift
  preferences), `get_duties` (the duty catalog, who is trained, and who has
  each off-shift duty), `get_timesheet` (hours by week, stipends, pay,
  paydays), and `get_schedule_changes` (the change log). They go through the
  integrations app's `POST /api/agent/pyre` (ops `schedule_requests`,
  `schedule_availability`, `schedule_duties`, `schedule_timesheet`,
  `schedule_changes`; `lib/pyre-agent/schedule-reads.ts` there) as the
  asker, which resolves their grants on every call and applies the
  dashboard's visibility rule for rule: a plain Schedule grant sees their
  own requests, time off, preferences, hours and pay, plus open subs, swap
  offers on them and duties (which the board shows everyone);
  `schedule:manage` sees everyone's requests (with reasons and notes), time
  off, preferences and hours; `schedule:timesheet` adds everyone's pay; the
  change log needs `schedule:changes`. People are named by display name —
  no emails. The scope carries `scheduleTimesheet` and `scheduleChanges` so
  the prompt can say what the person may see; `tests/schedule-reads.test.ts`
  here and `schedule-reads.test.ts` there pin the rules.
- **Around the studio: one tool per area.** Checklist runs
  (`get_checklist_runs`), the asker's own notifications
  (`get_my_notifications`), guests (`get_guest_sessions` for who's coming,
  `get_guest_checkins` for who is in and whose time is up,
  `get_guest_profile`), lost & found (`get_lost_found`), the suggestions
  queue (`get_suggestions`), schedule lint (`get_schedule_lint`), find a time
  (`find_a_time`), campaigns (`get_campaigns`, `get_campaign_performance`),
  email stats (`get_email_stats`), journeys (`get_journeys`, `read_journey`),
  newsletters (`get_newsletters`, `read_newsletter`), the email templates
  (`get_email_templates`), the events an email can feature
  (`get_email_events`; an event block needs only the `eventId`, and the
  integrations app fills in the rest from Momence) and the business numbers (`get_business_numbers`:
  revenue, costs, profit, attendance and members by day, week or month). Each is one op on the integrations app's
  `POST /api/agent/pyre`, implemented in `lib/pyre-agent/reads/` there: every
  read declares the page grant it needs (`canRead`, the same check the
  dashboard page makes) and its own filters, so a call brings in only the
  slice a question needs, and applies the dashboard's visibility to the
  person asking. None of them returns guest or staff emails, phone numbers,
  or tokens. The scope carries `reads`, the ops whose grant the person holds
  (computed from those `canRead`s by `knowledgeScopeForAccess`), so the
  prompt names only the tools they have and `agent/lib/knowledge/area-reads.ts`
  refuses the rest before the network; the integrations app checks the live
  grant again on every call. `tests/area-reads.test.ts` here and the
  `*.test.ts` beside each read there pin the rules.
- **Momence, directly (admins).** `query_momence`
  (`agent/lib/knowledge/momence.ts`) answers what the shaped reads do not:
  bookings and attendance per class, appointments, guests, memberships,
  sales, payments and report runs. Its description carries the endpoint
  overview and `reference: true` returns each endpoint's parameters, item
  fields and recipes without a network call. This app still holds no
  Momence credentials: the call is op `momence` on `POST /api/agent/pyre`
  (`lib/pyre-agent/reads/momence.ts` in the integrations app), which is for
  admins only, allows GET on a fixed list of `/host/*` paths (plus the
  member search, `POST /host/members/list`), makes the call with the host
  token, withholds contact details, addresses, birthdays and secrets, and
  cuts long results. Nothing it can reach books, cancels, checks in, tags
  or charges. `report` starts a total-sales report run, at most 10 a day
  (Momence allows 100 creations a day and the nightly sync needs its
  share). It is not an artifact source: a shared page would call Momence
  on every view. Admins' delegate helpers get it too, for sweeps over many
  sessions. Both apps' `momence.test.ts` pin the same endpoint list.
- **Stripe (admins).** `query_stripe` (`agent/lib/knowledge/stripe.ts`)
  answers what money moved: charges, refunds, disputes, fees and bank
  payouts. Momence takes payments through Stripe now and Pyre's own booking
  system will later, so reports here keep their history across the move.
  `summary` totals a range of Eastern days, by day, week or month, and is
  added up in the integrations app in whole cents, because a model cannot be
  trusted to add thousands of rows; `path` reads single payments, payouts,
  subscriptions and so on. This app holds no Stripe key: the call is op
  `stripe` on `POST /api/agent/pyre` (`lib/pyre-agent/reads/stripe.ts` in
  the integrations app), admins only, GET only on a fixed list of paths,
  with a restricted read-only key an admin sets on `/admin/ask/settings`
  (`lib/pyre-agent/api-keys.ts` there; in Supabase Vault, never sent here).
  Contact details, card and bank numbers, dispute evidence and receipt
  links are withheld. Artifacts can read it (source `stripe`): answers are
  kept five minutes, and a viewer who is not an admin gets `summary` only
  (`lib/pyre-agent/artifact-stripe.ts` there). Admins' delegate helpers get
  it too. Both apps' `stripe.test.ts` pin the same path list.
- **Showing a page.** `open_page` puts a page of the dashboard on the
  person's screen, with the chat beside it ("show me next week's schedule",
  "take me to the inventory"), and `list_pages` is the directory of pages
  they hold, with the views some addresses take (the schedule on a week, the
  shifts still short of people). The agent only asks: the integrations app's
  `POST /api/agent/pyre` (ops `pages`, `open_page`;
  `lib/pyre-agent/pages.ts` there) checks the person's grant for the
  address, and the chat they are in opens it when the tool's result arrives
  (`lib/pyre-agent/open-page.ts` there). Only paths under `/admin` are
  ever opened; `agent/lib/knowledge/pages.ts` cuts a dashboard link down to
  its path and refuses any other site before the network, and a routine's
  run or a task-comment reply, which nobody is watching, opens nothing. The
  agent cannot see the page, so the prompt has it read what was asked about
  with the other tools and say it in the chat as well. Links go to the thing
  itself: the `url` a tool returns for a shift, a shift note, a task, a goal,
  an SOP section, an inventory item or an order opens on it. For a spot with
  no address of its own (a step of an SOP, a row of the timesheet),
  `open_page` takes `highlight`, and any dashboard link can carry
  `mark=<words>`: the page scrolls to those words and highlights them
  (`lib/client/markText.ts` there, run by the admin layout on every page). `tests/pages.test.ts`
  here and `pages.test.ts` there pin the rules.
- **Artifacts.** `create_artifact` builds a page of the agent's own HTML,
  CSS and script (a dashboard, a document, a one-off page) and draws it in
  the chat; `update_artifact` changes one by exact find-and-replace edits or
  a whole new page, `read_artifact` and `list_artifacts` find them again,
  and `read_artifact_data` shows the agent the shape of a source before it
  writes the script that draws it. An artifact lives with its conversation
  until it is kept (`save`, or the Keep button), after which it is in the
  person's library at `/admin/ask/artifacts`, opens beside any page or as a
  full page, and can be shared with people or with everyone on Pyre Agent.
  The page runs in a sandboxed frame with no network (`lib/pyre-agent/artifact-frame.ts`
  in the integrations app): its only way to data is `pyre.read(source, input)`,
  which the dashboard answers **with the access of the artifact's owner**,
  whoever is looking: sharing an artifact shares everything it shows, and a
  page may read only the sources its own text names, so a share is not a way
  to the rest of what its owner can open. The sources are every read the
  agent has plus the floor's records (shifts, roster, shift notes, water
  log, incidents, SOPs: `lib/pyre-agent/reads/floor.ts` there), listed in
  `ARTIFACT_SOURCES`
  (`agent/lib/knowledge/artifacts.ts`), which must match
  `artifactSources()` there; `tests/artifacts.test.ts` here and
  `lib/pyre-agent/artifacts.test.ts` there pin the list. Store and rules:
  `lib/pyre-agent/artifacts.ts` and `POST /api/agent/pyre` (ops
  `artifact_create`, `artifact_update`, `artifact_get`, `artifacts`,
  `artifact_data`). A page can carry markdown (`<script type="text/markdown">` blocks, drawn by
  `lib/pyre-agent/artifact-markdown.ts` there); the checkboxes of its task
  lists are live for the owner, and a tick is written back into the page's
  own text as `[x]`, which is what `read_artifact` returns. Print on an
  artifact opens its printable copy (`/admin/ask/artifacts/<id>/print`), the
  same frame in black on white, and the print dialog, to print or save as a PDF
  (`lib/pyre-agent/artifact-print.ts` there). How to write a page (the format,
  styles, sources, changes, printing) is the `artifacts` skill
  (`agent/skills/artifacts.ts`, text in `agent/lib/prompts/artifacts.ts`),
  which the agent loads with `load_skill` when it is about to build or change
  one, so other conversations do not carry it. The skill and the tool are
  resolved for the knowledge role only. The agents app, the integrations app and migration
  `20261220192357_pyre_agent_artifacts.sql` go out together.
- **Who may ask** is the "Ask" checkbox on `/admin/users` (the
  `/admin/ask` page grant); the dashboard's ask route checks it on every
  request.
- **Web access.** `search_web` and `read_web_page` (`agent/lib/knowledge/web.ts`)
  let the assistant look outside Pyre, for what the records cannot hold (a
  manual, a regulation, a vendor's site). They answer only while the
  `pyre_agent.web` setting is on (/admin/settings, sent as `web` in the
  scope), and they only read: nothing here can act on another site.
  - Search is Exa through AI Gateway. The gateway runs it as a tool inside a
    model request, so a small relay model (`SEARCH_RELAY_MODEL`) makes that
    one call; no extra key, the gateway's own auth covers it.
  - Pages are read with eve's `web_fetch` implementation (https only, public
    addresses only), PDFs by `agent/lib/knowledge/web-pdf.ts` under the same
    address rules, as text in parts (`fromPage`).
  - The assistant reads private records and web text side by side, so
    `read_web_page` opens only a link the person typed (read from the audit
    log's questions), a link a search returned, or a link on a page already
    read (kept in session state, `agent/lib/knowledge/web-state.ts`). An
    address the model composed is refused before any request, which is what
    stops a page from having records carried out in a URL. A search query
    with an email address or a phone number is refused too. The dashboard
    does its part by not loading off-site images in an answer.
- **Audit log.** Every question lands in `public.knowledge_queries`
  (migration `20260903130000_knowledge_queries`) with the asker, their
  scope, each tool call and its input, the answer, and the outcome. The
  channel handlers in `agent/channels/eve.ts` and the hook in
  `agent/hooks/knowledge_audit.ts` write it from the event stream, so a
  closed browser tab never loses a record. Admins review it at
  `/admin/ask/log`.
- **Goals and boards.** When the scope says `boards` (the person holds the
  Boards tool or a `board:<slug>` grant), the role also gets
  `get_goals_and_boards`, `read_board`, `find_cards`, and the `propose_*`
  tools (`agent/lib/knowledge/boards.ts`). All of them call the integrations
  app's `POST /api/agent/pyre` with the asker's email from the scope; that
  route resolves their grants fresh on every call and owns the progress
  math. Proposals never touch a board: each is stored in
  `public.pyre_agent_actions` (migration `20261016161625_pyre_agent_actions`)
  as the exact dashboard request to replay, drawn in the chat with Apply and
  Dismiss, and applied by `/api/admin/agent-actions` through the board routes
  as the person.
- **Inventory.** When the scope says `inventory` (the person holds
  `/admin/inventory`), the role also gets `get_inventory` (the list with
  stock, re-order levels, what is low or due, usage and run-out, who last
  counted each item and the shift note it came from when the suggester read
  it there) and `propose_inventory_update` / `propose_inventory_item`
  (`agent/lib/knowledge/inventory.ts`). Same path as the boards: `POST
  /api/agent/pyre` as the asker, a `pyre_agent_actions` row the person
  applies, replayed through `/api/admin/inventory` under their own grants —
  so anyone with the page may count, and only `inventory:manage` may change
  anything else or add an item.
  Orders from vendors work the same way: `get_inventory_orders` (`op:
  'inventory_orders'`: open, delivered or cancelled orders, each line with
  what has come in and what is still to come) and
  `propose_inventory_order` / `propose_inventory_order_update` (placing,
  changing or cancelling one — `inventory:manage`; a line is an item on
  the list, or something named that the list does not count, like a new
  fire pit, whose delivery is tracked on the order without stock) and
  `propose_inventory_order_receipt` (marking a whole order or some lines
  delivered — anyone with the page), replayed through
  `/api/admin/inventory-orders` and `/api/admin/inventory-order-receipts`.
  `suggest_inventory_changes` is the other path, for counts read out of
  shift notes rather than given by the person: it files the batch — counts
  (`inventory.count`), new items (`inventory.create`) and deliveries on open
  orders (`inventory_order.receive`) — in the shift-note
  suggestion pipeline (`op: 'suggest_inventory'`), each credited to the note
  it came from, as one run an admin reviews and approves together.
- **Customer email.** With the Journeys, Newsletters, Campaigns or Email
  Templates page, the
  role reads journeys (`get_journeys`, `read_journey`), newsletter issues
  (`get_newsletters`, `read_newsletter`) and campaigns, and suggests changes
  through the same suggestion pipeline as SOPs and messages (`op: 'suggest'`,
  `agent/lib/knowledge/suggest.ts`): `suggest_journey_edit` (the whole
  definition against the revision it read), `suggest_new_journey` (created
  off and in test mode; `propose_journey_sections` arranges the page's
  sections and journeys, as a proposal), `suggest_newsletter_edit` / `suggest_new_newsletter`
  (drafts only, never sent by approving; `propose_newsletter_sections`
  arranges the page's sections and issues, as a proposal) and `suggest_campaign_edit` /
  `suggest_new_campaign`, and with the Email Templates page,
  `suggest_template_edit` (the whole doc of an email whose words are in the
  database, against the revision `get_email_templates` returned; staff
  emails are approved by admins only). The templates staff make to start
  newsletters and journey emails from never send, so those are proposals:
  `propose_new_template`, `propose_template_change` (name, words, or the
  description on any template's card) and `propose_template_sections` (the
  page's sections and what sits in each). For the suggestions, whoever holds the page the change
  lands on approves it in the chat; anyone else's goes to the admins.
  Applying checks that grant again (the integrations app's
  `lib/suggestions/kinds`). Templates still in code are read only. Journeys and
  newsletters reach customers, so the agent never changes them directly and
  never uses `send_email` for them.
- **The mailing list.** With the Subscribers page, the role reads the list
  and one person's profile (`get_subscribers`: tags, segments, journeys,
  emails, history) and the segments (`get_segments`, which also counts who a
  set of rules would match), and proposes changes: `propose_new_subscribers`
  (sends the welcome email), `propose_subscriber_change` (the team's own
  tags; names and phone numbers for admins), `propose_unsubscribe`,
  `propose_new_segment`, `propose_segment_change` and
  `propose_segment_removal`. Adding, unsubscribing and deleting a segment ask
  first even with auto-approve on, unless the person changes that. The checks
  are in the integrations app's `lib/pyre-agent/subscribers`. A page the
  agent builds can read the segments' counts, never the people. Email
  performance (`get_email_stats`) is read only.
- **Routines.** People save requests on `/admin/ask/routines` to run on a
  cadence (every so many days, weeks or months, on chosen weekdays, a date or
  a weekday of the month, at one or more Eastern hours). The integrations cron tick (`pyre-agent-routines`) opens each due
  run as a knowledge session for the routine's owner, with
  `x-pyre-routine-run: <run id>`; the channel stamps it on the session as
  `routine`, and when the turn ends it reports to the integrations app's
  `POST /api/agent/routines` (`agent/lib/knowledge/routines.ts`), which closes
  the run and notifies the owner. Tables: `pyre_agent_routines`,
  `pyre_agent_routine_runs` (migration `20261016170216_pyre_agent_routines`).
  A routine can go without groups of tools (`toolsOff` in the scope, the same
  switch as a chat's, over every group in `TOOL_GROUPS`; the SOPs, checklists,
  photos, messages and memories are always there), and can let chosen kinds of
  change apply at once: the scope carries `routineRunId`, each propose call
  sends it back, and the integrations app looks up what the routine allows.
- **Memories.** Short notes the agent keeps about each person
  (`pyre_agent_memories`, migration `20261221191514_pyre_agent_memories`).
  The instructions resolver reads the asker's memories straight from the
  database at the start of every knowledge turn and lists them, with their
  ids, at the end of the prompt (`agent/lib/knowledge/memories.ts`). The
  agent never writes them: `propose_memory`, `propose_memory_update` and
  `propose_forget_memory` are proposals like the board ones (kinds
  `memory.create`, `memory.update`, `memory.delete`), applied when the
  person presses Apply, or at once when their auto-approve covers the kind.
  They need only the Pyre Agent page. The person browses, adds, edits and
  deletes them on `/admin/ask/settings` (`/api/admin/agent-memories` in the
  integrations app, the route Apply replays through too). Pages
  (`pyre.write`) cannot change them.
- **Task comments.** Naming the agent in a comment on a card (`@pyre`, or
  the name set by `pyre_agent.mentionHandle` on `/admin/settings`) opens a
  knowledge session as the person who wrote the comment, with the card and
  its thread in the opening message and `x-pyre-card-mention: <mention id>`;
  the channel stamps it on the session as `cardMention`, and when the turn
  ends it reports to the integrations app's `POST /api/agent/card-mentions`
  (`agent/lib/knowledge/card-mentions.ts`), which posts the answer on the
  card as a comment from the agent. Proposals made there wait in the
  conversation for the person who asked. Table: `pyre_agent_card_mentions`.
- **Internal email.** `send_email` (`agent/lib/knowledge/email.ts`) sends an
  email now, written by the agent for the person in the conversation — or
  for a routine's owner, which is the point: "Every Monday, email the shift
  leads what needs re-ordering", "Every morning, email me a digest of
  yesterday's shift notes". It goes through `POST /api/agent/pyre` (op
  `email`; `lib/pyre-agent/email.ts` in the integrations app), which resolves
  every recipient against the active staff roster — "me", "admins", "shift
  leads", "everyone", a display name, or the email on their staff row — and
  refuses the whole email if any is not on it, so it can never reach a guest,
  a vendor, or an address read out of a document. It sends through
  `sendTemplate` as the `pyre-agent-email` template, from the agent's address. A reply from anyone who holds the Pyre
  Agent page continues the conversation or routine run that sent it
  (`pyre_agent_email_threads`, `started_by = 'agent'`), with the person copied;
  anyone else's goes to the person. The person
  chooses whether recipients get the email alone (the default: they can reply
  into the conversation without seeing it) or the conversation too
  (`shareChat`, its owner only). It is sent
  as plain text, unlike the branded emails, with a link back to the
  conversation for whoever can open it —
  logged in `email_sends` with a send key of session + content, so a
  replayed tool step cannot send twice; a session may send at most 10
  emails. Recipients come back by display name only. Like every template,
  it delivers only to whitelisted addresses until it is turned live on
  `/admin/email-templates` (or `EMAIL_LIVE_TEMPLATES`). The prompt has the
  agent show a draft and wait for a yes in a live chat, and send without
  asking in a routine run.
- **Push notifications.** `send_push` (`agent/lib/knowledge/push.ts`) sends
  the person the agent works for (the asker, a routine's owner, or whoever
  gave it a task) a short alert: a `agent_alert` row in their inbox and a
  Web Push notification on every device they turned push on for at
  `/admin/notifications`. It goes through `POST /api/agent/pyre` (op
  `push`; `lib/pyre-agent/push.ts` in the integrations app) with no
  recipient from the model, so it can only reach that one person, and their
  own switches decide inbox and push. The link must be a dashboard page they
  can open. A replay within 10 minutes is reported as already sent; at most
  10 alerts per session and 20 per person per hour. Push itself needs
  `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` on the integrations app; without
  them the alert still lands in the inbox and the result says nothing was
  pushed.
- **Conversations that outlive their session.** When someone writes into a
  conversation whose session has ended, the integrations ask route starts a
  new session whose opening message carries the conversation so far in an
  `<earlier-conversation>` block (newest turns first to fit, scrubbed of the
  message's own tags; `lib/knowledge/carry.ts` there) and links the new
  session to the conversation in `public.pyre_agent_session_links`
  (migration `20261016172954_pyre_agent_session_links`), so the history shows
  one conversation across sessions.
- **Leaving and coming back.** The Pyre Agent page keeps the open
  conversation in `?c=` and localStorage. On return it reloads the history
  and, when the last question is still being answered, reattaches through the
  ask route's resume mode, which replays the session's newest turn from its
  `turn.started` and then streams live.

### Staff-scheduling drafter

## How it fits together

```
Momence ──(sync-shifts cron + admin buttons, apps/integrations)──▶ shifts table
                                                                      │
agent/tools/get_week_context ── reads Supabase directly ──────────────┤
agent/tools/save_proposal ──▶ POST /api/agent/proposals (integrations)│
                                  validates + writes draft batch      │
admin board ── proposal banner, dashed "AI draft" cards, approve ─────┘
```

- The agent holds **no Momence credentials** and does **no schedule writes**
  of its own: reads go straight to Supabase with a dedicated key; the one
  write path is the integrations endpoint, which validates drafts with the
  same parsers as manual edits and hard-rejects assignments over busy time
  off. Shared pure logic (availability, hours, window math) lives in
  `@pyre/schedule-core`.
- Triggers: the board's "✦ Draft schedule" button (`POST
  /api/admin/schedule-draft` → `POST {this app}/eve/v1/session`), and Pyre
  Agent for anyone who manages the schedule (`draft_schedule` /
  `revise_schedule_draft` → `/api/agent/pyre` → the same run, in
  `lib/schedule/draft-run.ts` on the integrations side). There is no cron:
  to draft every week, save a Pyre Agent routine ("Draft next week's
  schedule", Mondays at 9am) on `/admin/ask`. Whoever asked from Pyre Agent
  is notified when the draft lands, with a link back to the conversation,
  where they can ask for changes and confirm parts of it
  (`propose_schedule_review`, applied only when they press Apply).
- The button opens a composer first: the admin can add an optional note for
  the run ("give Sarah a shift to lead"), which rides in as an `<admin-note>`
  block on the session's opening message. It steers judgment only — the hard
  rules in `agent/instructions.md` and the server-side validation still bind.
- **Standing instructions.** The requirements that hold every week ("Wes
  never works Sundays") are kept once by an admin, in the ⚙ Settings panel on
  `/admin/schedule`, and stored as the singleton
  `schedule_agent_instructions` row (migration
  `20260917120000_schedule_agent_instructions`, written via `POST
  /api/admin/schedule-instructions`, admin-only). This app reads that row
  when a scheduler session starts (`agent/lib/prompts/standing.ts`, ~30s
  cache) and `schedulerInstructionsWith` appends it to the system prompt as a
  `<standing-instructions>` block — so it reaches board drafts, refinement
  turns, and Pyre Agent drafts alike, with no redeploy. Precedence, spelled
  out in the prompt: hard rules > a run's `<admin-note>` > standing
  instructions > the judgment guidelines. Both sides sanitise the text
  (`sanitizeStandingInstructions` in `@pyre/schedule-core`), and an
  unreachable row reads as "none set" rather than failing the draft.
- Re-drafting a week supersedes its open draft; accepted rows are never
  touched.

## Environment

See `.env.example`. Key segmentation is per deployment boundary: one
dedicated Supabase secret key for this whole app (`SUPABASE_AGENTS_SECRET_KEY`
— mint it in the Supabase dashboard, revocable independently of
integrations'), `AGENT_API_SECRET` for outbound writes to integrations,
`EVE_CHANNEL_SECRET` for inbound session triggers. A future agent needing
riskier access should graduate to its own Eve app + Vercel project.

## Session protocol (eve ≥ 0.31)

Sessions are addressed by id alone: follow-ups `POST /eve/v1/session/:id`
with `{ message }` (no continuation token), and an ended session answers
`409 session_not_active`. Stream text appends are deltas (`messageDelta`);
the integrations Ask proxy accumulates them. See
`apps/integrations/src/lib/schedule/eve-session.ts`.

### Turn policy, Stop, and the chat's queue

The channel's default is `turnPolicy: "queue"`: a follow-up that lands
mid-turn waits for the turn to finish instead of steering it. The Pyre Agent
chat never relies on it for queueing, though. eve may fold several queued
messages into one turn and does not promise a durable FIFO, and the chat
wants one reply per message. So the chat keeps its own queue
(`public.pyre_agent_queued_messages`, via `/api/admin/knowledge-queue`) and
sends the next message only once the running turn has ended; the Ask route
still answers a plain send into a running turn with 409.

- **Send now (steer).** A queued message sent with `turnPolicy: "steer"`
  joins the running turn under the same `turnId`: eve interrupts pending
  model generation (a running tool finishes first; once answer text has
  started, it waits for the next boundary). The audit hook keeps the turn's
  first message as its `question` and records later ones in `steers`
  (`questionUpdate` in `lib/knowledge/audit.ts`), so the history, the review
  log and the chat's reattach matching keep the original question.
- **Stop.** `POST /eve/v1/session/:id/cancel` with the observed `turnId`
  (so a late cancel never stops a newer turn). The stream shows
  `turn.cancelled` then `session.waiting`, and the session takes the next
  message as usual. The `turn.cancelled` handler records the row as
  `cancelled`. The answer text streamed so far is not in eve's durable
  history, so the chat, which has it, saves it onto the cancelled row, and
  the history shows it labelled Stopped. Read-only tools that call the
  integrations app pass `ctx.abortSignal`, so a slow read doesn't hold up
  the cancel. Tools that change something are left to finish. Stop does not
  cancel background work (`tasks` is not sent), so a schedule draft the turn
  started keeps running. Routines and suggester runs report a cancelled
  turn as a cancelled run, as before.

## Local dev (Node 24)

```bash
mise exec node@24 -- yarn workspace pyre-agents dev          # eve dev (schedules never auto-fire locally)
```

Point `INTEGRATIONS_BASE_URL` at a local integrations dev server. For evals
without writing anything, set `AGENT_FORCE_DRY_RUN=1` and run
`yarn workspace pyre-agents eval`.

## Deploy checklist

1. Migrations applied (`staff_scheduling`, `staff_scheduling_import`,
   `schedule_proposals`): `yarn workspace @pyre/supabase migrate` locally,
   `db:push` for prod.
2. Mint the agents Supabase key; generate `AGENT_API_SECRET` and
   `EVE_CHANNEL_SECRET` (e.g. `openssl rand -hex 32`).
3. New Vercel project **pyre-agents**: Root Directory `apps/agents`, Node 24,
   AI Gateway enabled, env vars from `.env.example`.
4. pyre-integrations env additions: `AGENT_API_SECRET`, `AGENTS_BASE_URL`
   (this app's deployment URL), `EVE_CHANNEL_SECRET`.
5. **Protected (preview/staging) deployments only.** Vercel Deployment
   Protection 401s server-to-server calls at the edge, before either app's
   own bearer check runs. For each protected side, Settings → Deployment
   Protection → Protection Bypass for Automation → generate, then hand the
   secret to the *caller*: pyre-agents' secret becomes
   `AGENTS_PROTECTION_BYPASS` on pyre-integrations, and pyre-integrations'
   becomes `INTEGRATIONS_PROTECTION_BYPASS` on pyre-agents. Both hops need it
   — the button-draft call out and the `save_proposal` write back. Leave both
   unset in production, where neither deployment is protected.
6. Verify `GET /eve/v1/health`, then button-draft a future week from
   `/admin/schedule`.
7. To draft on a schedule, save a Pyre Agent routine on `/admin/ask` (the
   hourly integrations tick runs it as its owner); see Triggers above.
