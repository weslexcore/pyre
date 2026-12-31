# @pyre/integrations

Dedicated backend service (Astro SSR on Vercel) that connects Momence — the booking
system and source of truth for members, sessions, and purchases — to everything
downstream: transactional and marketing email (Resend),
product analytics (PostHog), and a custom email journey engine.

There is no UI here (aside from a placeholder index page). The entire app is API
routes driven by two kinds of input:

- **Webhooks** — Momence, Resend, and Mailchimp push events to us.
- **A single hourly cron** — sweeps
  member audiences, and advances email journeys.

For step-by-step walkthroughs of how events move through the system, see
**[docs/event-flows.md](docs/event-flows.md)**. For where every business
number Pyre Agent reports (revenue, costs, profit, attendance) comes from, see
**[docs/business-metrics.md](docs/business-metrics.md)**.

## System overview

```mermaid
flowchart LR
    subgraph inbound["Inbound"]
        MOM["Momence<br/>(bookings, members)"]
        RESWH["Resend<br/>(email events)"]
        MCWH["Mailchimp<br/>(unsubscribes)"]
        CRON["Upstash QStash<br/>schedule (hourly)"]
        USER["Email recipient<br/>(unsubscribe click)"]
    end

    subgraph app["@pyre/integrations (Astro SSR on Vercel)"]
        direction TB
        WH_MOM["/api/webhooks/momence"]
        WH_RES["/api/webhooks/resend"]
        WH_MC["/api/webhooks/mailchimp"]
        TICK["/api/cron/tick"]
        UNSUB["/api/unsubscribe"]

        SEND["sendTemplate()<br/>single email choke point"]
        ENGINE["Journey engine"]
        SUPPR["Suppression store"]
        BUS["Trigger bus"]
    end

    subgraph outbound["Outbound"]
        RESEND["Resend<br/>(email delivery)"]
        PH["PostHog<br/>(analytics)"]
        HOSTAPI["Momence Host API<br/>(live member reads, tags)"]
    end

    subgraph stores["State"]
        SB[("Supabase<br/>journeys, send log,<br/>suppressions")]
        REDIS[("Upstash Redis<br/>cursors, caches,<br/>webhook traces")]
    end

    MOM --> WH_MOM
    RESWH --> WH_RES
    MCWH --> WH_MC
    CRON --> TICK
    USER --> UNSUB

    WH_MOM --> BUS --> ENGINE
    WH_MOM --> SEND
    WH_MOM --> PH
    TICK --> ENGINE
    ENGINE --> SEND
    ENGINE --> HOSTAPI
    WH_RES --> SUPPR
    WH_RES --> PH
    WH_MC --> SUPPR
    UNSUB --> SUPPR
    SUPPR --> RESEND
    SEND --> RESEND
    SEND --> SB
    ENGINE --> SB
    SUPPR --> SB
    ENGINE --> REDIS
    WH_MOM --> REDIS
```

Key design decisions:

- **Momence is never mirrored.** Journeys and sweeps read member state live from the
  Momence Host API at decision time. The only durable state we keep is *our own*:
  enrollments, the send log, suppressions, and the mailing list. The list keeps
  each customer's name, phone number and tags from Momence (segments go by the tags):
  they arrive with the member webhook, and the daily `mailing-list-momence` job
  refreshes the numbers and the tags. A name or number an admin edited on the
  Subscribers page is kept over Momence's (`edited_fields`).
- **All email flows through one function.** `sendTemplate()`
  ([src/lib/email/send.ts](src/lib/email/send.ts)) applies the dev-mode whitelist,
  the marketing suppression check, send-key dedupe, unsubscribe headers, and
  template rendering. No call site can bypass compliance.
- **Everything is idempotent.** Webhooks can be retried by Momence, and cron jobs
  re-scan audiences every hour. Redis idempotency keys, `email_sends.send_key`
  unique claims, and the `journey_enrollments` unique constraint make repeats no-ops.
- **Best-effort boundaries.** A Resend or PostHog outage never 500s the Momence
  webhook (which would trigger Momence retries); trigger fan-out never fails its
  producer.

## HTTP surface

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/api/webhooks/momence` | POST | Shared secret + optional HMAC signature | Member, address, and booking events from Momence |
| `/api/webhooks/momence-backfill` | POST | `MOMENCE_BACKFILL_SECRET` | Manual bulk add of Momence members to the mailing list |
| `/api/webhooks/resend` | POST | Svix HMAC signature | Email engagement events + bounce/complaint suppression |
| `/api/webhooks/mailchimp` | GET/POST | URL secret param + HMAC signature | Mailchimp unsubscribes/cleans into the suppression store |
| `/api/cron/tick` | GET/POST | `Bearer CRON_SECRET` | Hourly cron entry point (QStash schedule) — runs all registered jobs |
| `/api/admin/schedule-lint` | GET/POST | Admin session cookie | Schedule-lint rules: list, create, update, delete, preview findings, run and email |
| `/api/unsubscribe` | GET/POST | HMAC-signed token | Footer-link (GET) and RFC 8058 one-click (POST) unsubscribe |
| `/api/partner/request` | POST | `Bearer PARTNER_API_SECRET` | Partner-discount verification intake, relayed server-to-server from the landing page |
| `/api/partner/decision` | GET | HMAC-signed token | One-click partner confirm/deny — tags the member in Momence on confirm |
| `/api/img/[...path]` | GET | none | Caching proxy for Momence session images used in emails |

Every webhook route is wrapped by `instrumentWebhook()`
([src/lib/webhooks/instrument.ts](src/lib/webhooks/instrument.ts)), which records a
full execution trace (event type, per-step spans, duration, errors) to Redis. The
admin dashboard reads those traces for observability.

### Admin dashboard

`/` is the admin sign-in page (Momence OAuth); `/admin` is the tool directory.
People are managed from `/admin/users` (the `staff` table — one row per person,
covering both dashboard access and the scheduling roster): admins see every
page, other users see only the pages granted to them, and the same row carries
`is_founder` and `active` ("available to schedule"). The `ADMIN_EMAILS` /
`STAFF_EMAILS` env vars are a bootstrap fallback only, applied while the table
has no admin row. Every `/admin/*` page shares `AdminLayout` (server-side
gate + responsive nav) and every `/api/admin/*` route re-checks the session via
`requireAdmin` or `requirePage`.

Every admin page is a thin `.astro` shell around a React island that reads its
JSON from `/api/admin/*`. The islands share one client-side data layer in
`src/lib/client/`:

- `cachedJson.ts` — a stale-while-revalidate cache keyed by URL that survives
  `ClientRouter` navigations, so returning to a page paints its last data at
  once. An entry younger than `FRESH_MS` is painted without a revalidation.
- `pageData.ts` — the URLs each admin page reads first. `AdminLayout` warms them
  when a link to the page is hovered, touched or focused, and again when the
  navigation starts, so the island finds its data already cached when it mounts.
- `optimistic.ts` — mutations change the view first and send the request behind
  it, rolling back only when the server refuses. Islands keep their lists
  interactive while a save is out instead of disabling the page on a busy flag.

The directory groups tools into three sections: Operations, Marketing, and
Monitoring.

| Route | Section | Purpose |
| --- | --- | --- |
| `/admin` | — | Tool directory |
| `/admin/water` | Operations | Cold tub water log — test results, chemical doses, dosing recommendations |
| `/admin/schedule-lint` | Operations | The checks run against the Momence schedule: set which Momence tags mean which session type, the look-ahead and the run hour, switch built-in rules off or tune them, add opening-hours / required-tag / expected-capacity / duration-variants rules, preview what they catch, mark a finding resolved so it stops being emailed, run the email by hand |
| `/admin/guests` | Operations | Guest profiles — staff-facing preferences and notes per Momence member, beside their live Momence account; `/admin/guests/sessions` shows who is booked into each session |
| `/admin/emails` | Marketing | Opens on the first of its views the person holds. A grant of `/admin/emails` opens them all; each can also be granted alone, except Segments, which comes with Subscribers |
| `/admin/newsletters` | Emails | Newsletters: write, file into sections, schedule and send |
| `/admin/journeys` | Emails | The automatic email series: file into sections, steps, audiences, on and off |
| `/admin/email-templates` | Emails | Templates: a card for every email the app sends (preview, words, live or gated, test sends) and every template people made to start a newsletter or journey email from, each with a description staff can change, filed into sections; and the whitelist |
| `/admin/subscribers` | Emails | Who is on the mailing list, when they were last emailed, who left and how, as a table to sort and search, and people added by hand. A row opens the person's profile, with every email they were sent and what became of it; the emails themselves (from Resend for 30 days, newsletters for good), their way through each journey, step by step, and a history of their details, tags and opt-outs; admins can edit names and phone numbers there. Phone numbers and tags are kept on the list, from Momence; staff add tags of their own beside those, which stay on the list and never go to Momence |
| `/admin/segments` | Emails | Parts of the mailing list to send a newsletter to, by rules (sign-up source, Momence tags, dates, clicks) and people added by hand |
| `/admin/email` | Emails | Performance: sends, errors, deliverability, journeys |
| `/admin/utm-assist` | Marketing | Tracked-link builder: UTM links, QR codes, short links, shared campaigns |
| `/admin/campaigns` | Marketing | Campaign performance (short-link clicks + PostHog attribution) |
| `/admin/webhooks` | Monitoring | Webhook execution log + health stats |

The UTM/webhook/campaign tools were ported from the landing-page admin and read
the same shared Upstash store via `@pyre/webhook-core`. Campaign performance
additionally needs `POSTHOG_PERSONAL_API_KEY` (Query Read scope) and
`POSTHOG_PROJECT_ID` set on this deployment. `PUBLIC_SITE_URL` supplies the
landing-site origin for short links (`/s/<code>` redirects stay on the landing
site), event links, and the blog-posts/events feeds UTM Assist consumes.

### Guest profiles

`/admin/guests` is what staff know about a guest that Momence has no room for:
how hot they like it, which scents, whether they plunge, what they drink,
whether they live nearby or are visiting. Three tables back it (migration
`20260906120000_guest_profiles.sql`):

- **`guest_profile_fields`** — the questions, configured on
  `/admin/guests/fields` (needs `guests:manage`). Each has a kind (pick one,
  pick any, yes/no, text, number), options, a section heading, and a
  `show_on_roster` flag. Keys and kinds are permanent; fields are retired, not
  mutated, so old answers stay readable. A starting set is seeded.
- **`guest_profiles`** — one row per Momence member: a one-line summary plus
  `field_values` (jsonb keyed by field key, validated against the fields at
  write time). Name and email are cached copies for search; Momence stays the
  source of truth and the profile page reads the account, active packs,
  purchase history, and session history live via `/api/admin/guest-momence`.
- **`guest_profile_notes`** — dated free-text observations with the author's
  session email; the flexible half of a profile.

`/admin/guests/sessions` lists the day's Momence sessions and, per session,
everyone booked with their profile summary, roster-flagged answers, latest
note, first-visit flag, and member/pack standing (one Host API call per person,
inside a time budget — `enriched: false` means it ran out). Nothing here is ever
shown to a guest.

### Connected apps

Staff can use Pyre's tools from an AI app of their own (Claude, ChatGPT, Cursor,
anything that speaks MCP) instead of the Pyre Agent chat. They add the address
on `/admin/ask/apps` (`<origin>/mcp`) to the app as a custom connector; it sends
them to `/admin/ask/connect` to sign in and approve it. It needs a grant of
Pyre Agent (`/admin/ask`). The chat itself stays in their app; Pyre keeps what
the app did. The code is in `src/lib/connected-apps/`.

- **Sign-in** (`oauth.ts`, `store.ts`): this app is a small OAuth 2.1 server for
  its own `/mcp` and nothing else. Apps register themselves
  (`/api/oauth/register`), PKCE is required, and tokens are opaque and stored
  hashed. An access token lasts an hour, a refresh token 60 days and one use.
  Supabase Auth's own OAuth server is not used on purpose: its tokens are full
  sessions, and can change the person's password.
- **Access**: worked out from the `staff` table on every request, so an app
  loses a tool when its person loses the page.
- **Tools** (`tools.ts`): search, SOPs, schedule, shift notes, water log, boards
  and inventory to read; tasks, comments and inventory changes to propose. Guest
  profiles, incidents, money, pay and the mailing list are left out. The list is
  separate from Pyre Agent's (`apps/agents`), so a tool added there is not
  offered here until it is added here too.
- **Changes** are proposals (`pyre_agent_actions`, with `connected_app_id`). The
  tool answers with a link to `/admin/ask/changes/<id>`, where the person
  presses Apply. Auto-approve never applies to them.
- **The record** (`connected_app_calls`): each call with its person, app, input
  and outcome, written before the tool runs; if it cannot be written, the tool
  does not run. People see their own on `/admin/ask/apps`, admins everyone's.
  The app's database role cannot delete from it.

## The hourly cron

An Upstash QStash schedule (cron `0 * * * *`) POSTs to `/api/cron/tick` once an
hour, forwarding the auth header via `Upstash-Forward-Authorization: Bearer
$CRON_SECRET`. (Vercel's own crons require the Pro plan; QStash schedules are free
and Upstash is already part of the stack.) The
tick runs every job in [src/lib/cron/jobs.ts](src/lib/cron/jobs.ts) sequentially
inside a shared ~50s time budget. Jobs that run out of time persist a Redis cursor
and resume next tick.

```mermaid
flowchart TD
    TICK["/api/cron/tick<br/>(hourly QStash schedule)"] --> J1
    subgraph jobs["Jobs, in order, sharing one time budget"]
        J1["1 · journey-sweeps<br/>scan member audiences, enroll matches"]
        J2["2 · journey-advance<br/>send due journey steps"]
        J3["3 · credit-reminders<br/>expiring / unused credit pack nudges"]
        J4["… partner / referral maintenance, sync-shifts,<br/>schedule-lint (daily, 3am ET), business syncs,<br/>lost-found sweep, weekly-shifts (Mondays)"]
        J1 --> J2 --> J3 --> J4
    end
```

The `lost-found-cleanup` job permanently removes items 30 days after their
recorded pickup or donation, including their stored photos, attachment records,
notices, and audit events. It runs on the existing hourly tick, processes up to
100 items per status per run, and retains database records for retry if storage
deletion fails. Preview candidates with
`/api/cron/tick?job=lost-found-cleanup&dryRun=1` using the cron authorization header.

Useful manual invocations:

```bash
# All jobs, report-only (no sends, no state writes)
curl -H "Authorization: Bearer $CRON_SECRET" "https://<integrations>/api/cron/tick?dryRun=1"

# One job
curl -H "Authorization: Bearer $CRON_SECRET" "https://<integrations>/api/cron/tick?job=journey-advance"

# Manually enroll a member into a journey (for whitelist testing)
curl -H "Authorization: Bearer $CRON_SECRET" "https://<integrations>/api/cron/tick?enroll=<memberId>&journey=<journeyId>"

# Run one job now, ignoring its own day gate
curl -H "Authorization: Bearer $CRON_SECRET" "https://<integrations>/api/cron/tick?job=schedule-lint&force=1"
```

### Schedule lint

The schedule is built by hand in Momence, and Momence's API has no way to edit
a session, so the most the integrations app can do is notice when the schedule
is wrong and say so. The `schedule-lint` job reads the Momence events feed for
the next 28 days (changeable on the page) and runs every rule in `src/lib/schedule-lint/rules/`:

| Rule | Severity | What it catches |
| --- | --- | --- |
| `special-event-overlap` | cancel / notice | Regular sessions sitting under a `Special Event`-tagged session. Open Hours and Social slots are "cancel"; anything else is "review". |
| `untagged` | fix | A published session with no recognised type tag (it gets the generic confirmation email and no category on the site). |
| `draft-soon` | fix | A draft starting within 7 days. |
| `duplicate` | fix | Two published sessions with the same title, type, room, start, and length. |
| `capacity-outlier` | notice | A session whose capacity differs from the other sessions of its type and length (needs 6 siblings). |
| `horizon-short` | notice | Open Hours / Social published fewer than 14 days out. |

What every rule shares is under **Tags and timing** on `/admin/schedule-lint`:
the Momence tags that mean each session type (types can be added), how many
days ahead a run looks, and the hour of the daily run. It is the `settings` row
of `schedule_lint_rules`, validated by `src/lib/schedule-lint/settings.ts`;
without one the defaults apply. These tags are the lint's own: confirmation
emails keep using `TAG_TO_TYPE` in `src/lib/momence-events.ts`. A change that a
saved rule could not run with (removing a type it names, looking fewer days
ahead than it checks) is refused, naming the rule.

Every built-in can be switched off, renamed or tuned there, and every rule but
the overlap one can report as a fix or a notice (the table shows the defaults;
the overlap rule's severity follows its list of types to cancel). Admins can
also add rules from four templates — **opening hours** (sessions on
a closed day or outside the day's window), **required tag** (a title phrase that
must carry a tag), **expected capacity** (a type and length that must have
exactly N seats), **missing length options** (start times that should offer every
listed length). Rows live in `schedule_lint_rules`; a built-in has a row only
once someone changes it, and every row is validated against the rule kind's
fields on write and on read (`src/lib/schedule-lint/registry.ts`). The page's
**Preview findings** runs every rule (disabled ones too) against Momence right
now and lists what each catches, so a new setting can be checked before the
next email; **Email admins now** runs the real job.

Findings go to the admins as one `schedule-lint` email, grouped by severity,
every title linking to the session in Momence. The send key is
`schedule-lint:{week}:{digest}:{email}`, where the digest hashes the finding
keys, so the same list is emailed once. On top of that, a run only emails when
it raises a finding key the week has not already reported — the keys that went
out are kept in Redis under `schedule-lint:reported:{week}`. The feed moves
between runs (a session that finishes drops out of it, taking its finding with
it), so a changed list is not by itself worth an email: a new problem goes out
the day it appears, anything still open comes back when the week turns over,
and a list that only got shorter says nothing. **Email admins now** on the
admin page overrides that and sends the current list.

It runs two ways:

- **Daily, off hours**: the first tick at or after the hour set on the page (3am ET
  unless changed),
  gated by a Redis done-key — so at most one email a day. Momence session
  edits do not trigger runs; a day's changes are linted that night. A run that
  runs out of time mid-send sets `schedule-lint:resume` and the next tick
  finishes it.
- **By hand**: `?job=schedule-lint&force=1`, or `&dryRun=1` to see the findings
  and who would be emailed without sending.

Setup: add `schedule-lint` to `EMAIL_LIVE_TEMPLATES` once the first real run
looks right on the whitelist.

## Email system

`sendTemplate()` is the single choke point all email passes through:

```mermaid
flowchart TD
    CALL["sendTemplate(to, template, props, kind, sendKey?)"] --> DEV{"Dev mode &&<br/>recipient not whitelisted?"}
    DEV -- yes --> SUP1["suppressed: dev-mode"]
    DEV -- no --> KIND{"kind == marketing?"}
    KIND -- yes --> SUPCHECK{"Recipient in<br/>email_suppressions?<br/>(fails CLOSED)"}
    SUPCHECK -- yes --> SUP2["suppressed: unsubscribed"]
    SUPCHECK -- no --> HDRS["Add List-Unsubscribe headers +<br/>inject signed unsubscribeUrl prop"]
    KIND -- no --> CLAIM
    HDRS --> CLAIM{"sendKey set?"}
    CLAIM -- yes --> INSERT["Claim send_key in email_sends<br/>(unique index, BEFORE sending)"]
    INSERT -- conflict --> SKIP["skipped: already-sent"]
    INSERT -- claimed --> RENDER
    CLAIM -- no --> RENDER["Render React Email template<br/>from registry"]
    RENDER --> RESEND["Send via Resend<br/>(tags: template, kind, journey, step, campaign)"]
    RESEND -- ok --> DONE["sent · attach resend_id to log row"]
    RESEND -- error --> RELEASE["Release the send_key claim<br/>so a later sweep can retry"]
```

- **Transactional** email (booking confirmations, first-timer welcome) always sends;
  short-horizon webhook-retry dedupe lives in Redis
  ([src/lib/email/idempotency.ts](src/lib/email/idempotency.ts)).
- **Marketing** email (journeys, campaigns, reminders) is checked against the
  suppression list, carries one-click unsubscribe headers, and dedupes long-horizon
  via `email_sends.send_key` — claimed *before* the send, so concurrent sweeps can
  never double-fire (at-most-once semantics).

Templates are React Email components registered in
[src/emails/registry.ts](src/emails/registry.ts) (template key → subject builder +
component). The Resend tags attached at send time come back on Resend webhook
events, which lets PostHog attribute opens/clicks to a specific journey step.

### Formats

A newsletter, a journey email and a template made to start one share one content shape
(`blockContentSchema` in [schema.ts](src/lib/email/journeys/schema.ts)). Its `format`
says how it goes out:

- **unset:** designed, drawn from its blocks in the Pyre layout.
- **`plain`:** the blocks' words exactly as typed, sent as text with no HTML part
  ([src/emails/plain.ts](src/emails/plain.ts)). With no HTML, Resend can't count clicks, so
  only the `utm_` tags on its links show what it brought in.
- **`html`:** the author's own HTML, in `html`, in place of the blocks
  ([src/emails/custom-html.ts](src/emails/custom-html.ts)). Scripts, forms and frames are
  refused when it is saved. An event picked under it is kept as an event block that is
  never drawn and only fills its `{{event...}}` fields.

The postal address and unsubscribe link are added to all three. The emails the app sends
by itself (`email_templates`) are always designed.

### Event blocks

A newsletter, a journey email or a template can hold event blocks
([src/lib/email/events](src/lib/email/events)): pick a Momence event and the block draws
its picture, title, date, description and a button to its page. The block's words are
`{{eventTitle}}`, `{{eventDescription}}` and so on (`EVENT_FIELDS` in
[merge-fields.ts](src/lib/email/journeys/merge-fields.ts)); outside a block those fields
mean the email's first event, so a subject can say `{{eventTitle}}` too. The "Insert
variable" menu is the same above every input, from the `label`, `help` and `example` in
`EVENT_FIELDS`. Fields work in link and image addresses too, URL-encoded, anywhere after
the start of the address (`inAddress`); only `{{eventLink}}` and `{{eventImage}}` can be
the start.

A block can go by Momence tag instead of naming one event: it repeats for the next few
upcoming events with any of its tags (1 to 10, 3 unless changed), looked up at each send,
showing one with several slots or days once (`{{eventHours}}` and `{{eventDuration}}` cover
all its slots that day, `{{eventMoreDates}}` lists its other days; slots are matched by title) and
skipping events the email already features. When there are none the block is left out and
the email still sends. That suits journeys and templates, which outlive any one event.

The event's details are saved with the block and brought up to date from Momence for
every preview and send. If Momence can't be read, the saved ones are used.

- **Newsletter:** an event that was cancelled, unpublished or will have started by the
  send time stops it, at approval and again as it starts. The details are fixed when the
  first copies go out, so everyone gets the same email.
- **Journey:** the block is left out and the rest of the email still sends. An event field
  outside the block then needs a fallback, or the step is skipped like any missing field.

### Newsletter campaigns

An issue's links carry its campaign slug, and the campaign by that slug is made for it
([src/lib/email/newsletter/campaign.ts](src/lib/email/newsletter/campaign.ts)): when the
issue is sent or scheduled, never for a draft, so no campaign is left with nothing
attached. One that already exists is used as it is. A failure here never stops an issue.

### Newsletter segments

A newsletter goes to the whole list, the volunteer list, or a segment
([src/lib/email/newsletter/segments.ts](src/lib/email/newsletter/segments.ts)): everyone
on the list who matches all of its rules, plus people added by hand. Who that is gets
worked out in the database when it is asked for, so a segment keeps itself up to date.
Suppressed people are skipped at send time, as for any newsletter. A segment's rules
and people can't change while a newsletter is scheduled or sending to it, and it can't
be deleted while a draft is addressed to it.

### Journeys

The journey engine ([src/lib/email/journeys/engine.ts](src/lib/email/journeys/engine.ts))
runs multi-step, once-per-lifetime email sequences. State is deliberately thin: one
row per journey+member in `journey_enrollments` holding only the current step and
when it's due — everything else (has the member purchased? visited? unsubscribed?)
is re-checked live at send time.

```mermaid
stateDiagram-v2
    [*] --> active : enroll (event trigger or audience sweep)
    active --> active : step due → skipIf? skip · else send → schedule next step
    active --> exited : exitWhen() matches live Momence data
    active --> exited : recipient unsubscribed
    active --> completed : last step done (optionally writes a Momence tag)
    completed --> [*]
    exited --> [*]
    note right of exited
        Rows are never deleted —
        the unique (journey_id, member_id)
        constraint makes journeys
        once-per-lifetime.
    end note
```

Current journeys ([src/lib/email/journeys/registry.ts](src/lib/email/journeys/registry.ts)):

| Journey | Enrollment | Steps | Exit condition |
| --- | --- | --- | --- |
| `post-intro-offer` | Event: intro-offer purchase, or first-ever booking | Day 3 follow-up → day 10 credit-pack pitch → day 21 membership pitch (skipped if <2 visits) | Member buys anything beyond the intro |
| `review-request` | Sweep: members with 4+ checked-in visits, minus tag exclusions | Single review ask | — (completion writes a `Review Requested` tag back to Momence) |

Repeatable, per-pack sends (credit expiry at 14/3 days, quarterly unused-credit
nudges) are **not** journeys — they're direct sweeps in
[src/lib/email/triggers/credit-reminders.ts](src/lib/email/triggers/credit-reminders.ts)
that dedupe per bought-pack via `send_key`, since a member can buy packs repeatedly.

### Suppression

`email_suppressions` in Supabase is the single source of truth for marketing
consent. Every input funnels into `suppressEmail()`, which records the address and
mirrors the opt-out to Resend (the Mailchimp webhook stays until that account is
closed; nothing is sent to Mailchimp any more):

```mermaid
flowchart LR
    A["Unsubscribe link / one-click<br/>(/api/unsubscribe)"] --> S
    B["Resend webhook<br/>hard bounce · complaint · contact unsubscribe"] --> S
    C["Mailchimp webhook<br/>unsubscribe · cleaned"] --> S
    S["suppressEmail()"] --> T[("email_suppressions<br/>(source of truth)")]
    S -. mirror, best-effort .-> R["Resend contact<br/>unsubscribed"]
    T --> Q{"isSuppressed()?"}
    Q --> SEND["checked before every<br/>marketing send"]
```

The check **fails closed**: if the suppression store is unreachable, every marketing
send is treated as suppressed. Compliance beats reach.

### Partner verification (reciprocal discounts)

Members of partner businesses (BFT Carytown first) get 15% off via a Momence
**customer tag + price rule** — no discount code. The flow: a customer submits the
form on the landing page's partner page → landing page relays to
`/api/partner/request` → we email the partner contact signed one-click
Confirm/Deny links (`/api/partner/decision`) → on confirm, the member is
found-or-created in Momence and tagged, and the price rule applies the discount
automatically at checkout. The `partner-maintenance` cron job expires requests
past each partner's `decision_expiry_days` (default 14) and emails each partner
a quarterly reconciliation list of tagged members (send_key-gated). Code:
`src/lib/partner/`; the registry is the Supabase `partners` table, read through
the 30s cache in `src/lib/partner/registry.ts` and managed from `/admin/partners`.

Adding a partner requires manual Momence dashboard setup **before** launch:

1. Create the customer tag (e.g. `partner-bft`) — the tag map is Redis-cached
   for 24h, so create it first, or use "Refresh Momence tags" on the admin page.
2. Create a Price Rule keyed on that tag: N% off single sessions + credit packs.
3. Add the partner on **`/admin/partners`**: name, slug, tag name, discount, and
   the contact addresses that receive Confirm/Deny. No deploy needed.

The discount percent is **also hardcoded on the landing page** (`src/lib/bft.ts`
— `discountPercent`, the price multiplier, and the page copy) and in the Momence
price rule. Changing it in the dashboard updates the emails only; the other two
are manual. The admin page warns when they diverge.

`PARTNER_BFT_CONTACT_EMAIL` is a legacy bootstrap fallback, used only while a
partner row's `contact_emails` is empty. Import it from the admin page, then
delete the env var.

Shared env: `PARTNER_API_SECRET` (also set on the landing page along with
`INTEGRATIONS_API_URL`), `PARTNER_LINK_SECRET` (falls back to `CRON_SECRET`),
`PARTNER_CC_EMAIL` (Pyre address CC'd on partner-facing email).

## Data & state

| Store | What lives there |
| --- | --- |
| **Supabase** `journey_enrollments` | One row per journey+member (unique, never deleted): current step, `next_at`, status, exit reason |
| **Supabase** `email_sends` | Append-only send log + long-horizon dedupe via unique `send_key` |
| **Supabase** `email_suppressions` | Marketing suppression source of truth (unique lowercase email, reason, source) |
| **Supabase** `partners` | Partner registry: name, slug, Momence tag, discount, verifier contact emails, and the enable/expiry/reconciliation levers (managed from `/admin/partners`) |
| **Supabase** `partner_verifications` | Partner-discount verification workflow/audit state (pending → confirmed/denied/expired/revoked); the Momence tag itself stays the discount's source of truth |
| **Upstash Redis** | Sweep/sales cursors (`sales:cursor`, `sweep:*:cursor`), webhook-retry idempotency keys, short-TTL Momence caches (member packs, tag map), webhook execution traces (shared with the landing-page admin dashboard) |
| **PostHog** | `booking_completed/cancelled`, `purchase_completed`, `journey_*`, `email_delivered/opened/clicked/bounced/complained` — all keyed by lowercase email as distinct id |

Schema: [apps/supabase/migrations/20260714000000_email_marketing.sql](../supabase/migrations/20260714000000_email_marketing.sql).

## Directory map

```
src/
├── pages/
│   ├── api/
│   │   ├── webhooks/
│   │   │   ├── momence.ts           # member / address / booking events
│   │   │   ├── momence-backfill.ts  # manual bulk member sync
│   │   │   ├── resend.ts            # engagement analytics + bounce/complaint suppression
│   │   │   └── mailchimp.ts         # unsubscribe/cleaned suppression
│   │   ├── cron/tick.ts             # hourly cron entry point
│   │   ├── unsubscribe.ts           # signed unsubscribe link + RFC 8058 one-click
│   │   └── img/[...path].ts         # Momence image proxy for emails
│   └── index.astro
├── emails/
│   ├── registry.ts                  # template key → subject + component
│   ├── templates/                   # React Email templates
│   └── components/                  # shared layout, header/footer, colors, assets
└── lib/
    ├── analytics/                   # PostHog server-side capture
    ├── cron/                        # job registry + cron auth
    ├── email/
    │   ├── send.ts                  # sendTemplate() — the choke point
    │   ├── send-log.ts              # email_sends claims + audit
    │   ├── suppression.ts           # suppression store + outward mirroring
    │   ├── unsubscribe-token.ts     # HMAC-signed unsubscribe links
    │   ├── journeys/                # engine, types, journey definitions
    │   └── triggers/                # booking confirmation, credit reminders, ...
    ├── momence/host-api.ts          # authenticated Momence Host API client
    ├── purchases/                   # payment webhook → purchase_completed (packs, memberships)
    ├── triggers/dispatch.ts         # tiny internal event bus (webhook → engine)
    └── webhooks/
        ├── momence.ts               # webhook verification + member API helpers
        └── instrument.ts            # execution tracing for the admin dashboard
```

## Development

```bash
yarn workspace @pyre/integrations dev     # Astro dev server
yarn workspace @pyre/integrations email   # react-email template preview on :3030
```

Safety rails for testing against real data:

- `EMAIL_LIVE_TEMPLATES` — allowlist of templates that send for real
  (comma-separated exact keys and/or `prefix-*` globs, e.g. `partner-*`; `*` =
  everything live). Templates not on the list only reach `EMAIL_DEV_WHITELIST`
  addresses — everyone else is suppressed with a logged reason. Whitelisted
  recipients receive ALL templates, live or not. Unset = everything gated.
- `JOURNEY_FAST_MODE=true` — journey step delays run in minutes instead of hours,
  so a multi-week journey can be walked end-to-end in one sitting.
- `?dryRun=1` on the cron tick — every job reports what it *would* do without
  sending or writing state.

Environment variables are documented inline in [src/env.d.ts](src/env.d.ts).

## Email assets & caching

Transactional emails reference images by absolute URL through the `ASSET_BASE`
constant (`src/emails/components/assets.ts`), which points at this deployment's
`/email/` directory (the files in `public/email/`). Email clients fetch these
through their own image proxies (Gmail, Apple Mail Privacy Protection, etc.).

**Static email assets must be served with long-lived cache headers.** Vercel's
default for `public/` files is `Cache-Control: public, max-age=0, must-revalidate`,
which forces the client/proxy to re-fetch *every image on every open*. Under that
policy any transient hiccup — a serverless cold start, a brief 5xx, a proxy
timeout, or simply the client hitting its parallel-connection limit while loading
several images at once — silently drops an image, so icons and banners "sometimes"
fail to load.

This is configured in `vercel.json` and **must be kept in place**:

```json
"headers": [
  {
    "source": "/email/(.*)",
    "headers": [
      { "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }
    ]
  }
]
```

### Rules when working with email images

- **Keep the `/email/(.*)` cache header** in `vercel.json`. Never let email assets
  fall back to the `max-age=0, must-revalidate` default.
- **Version the URL when you replace an asset.** Because the header is `immutable`,
  proxies/caches keep a swapped-out file under the same name. When you change an
  existing image, either rename it or append a cache-buster (e.g.
  `${ASSET_BASE}/logo-header-creme.png?v=2`) so clients fetch the new bytes.
- **Keep assets small.** Large backgrounds (e.g. multi-MB PNGs) hog the client's
  few parallel connections and make smaller requests (badges/icons) more likely to
  be dropped. Compress aggressively and prefer JPG for photographic backgrounds.

When previewing locally, `ASSET_BASE` still points at the Vercel production URL, so
newly added/changed images won't appear until deployed. To preview them locally,
set `PUBLIC_EMAIL_ASSET_BASE` to a locally-served `/email` path (e.g.
`http://localhost:4321/email`).
