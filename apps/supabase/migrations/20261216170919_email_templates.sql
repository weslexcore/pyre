-- The coded emails' words move into the database.
--
-- Pyre Agent can read every email template and suggest changes to journeys,
-- newsletters and campaigns, but not to the other emails the app sends: their
-- words were React Email components in apps/integrations (src/emails), so a
-- copy change needed a developer. This makes them editable on
-- /admin/email-templates/<key>, with history, and lets Pyre Agent suggest
-- edits to them as it does journeys.
--
--   * email_templates          — one row per coded email (its registry key):
--                                the subject, the inbox preheader, and
--                                `content`, the journey/newsletter block model
--                                (background, logo, blocks) plus slot blocks
--                                that draw a coded section (a booking card, a
--                                shift table) by name. The app validates it
--                                per template (src/lib/email/templates/schema.ts:
--                                only that template's fields and slots, its
--                                required slots kept); the database only checks
--                                that it is an object. `revision` is bumped on
--                                every save, which is compare-and-swap on it.
--   * email_template_revisions — a full snapshot per save, like
--                                journey_revisions. Never updated or deleted.
--
-- Sends read the row through a 30-second cache. A missing row, or one that no
-- longer parses, falls back to the template's code component, so
-- transactional email never stops.
--
-- Not here: journey and newsletter (already blocks, edited on their own
-- pages), pyre-agent-email and admin-message (written for each send).
--
-- Access: the integrations app uses the service role. Signed-in staff who
-- hold /admin/email-templates may read and write these tables directly, one
-- policy per operation. The app further limits the staff emails (sub
-- requests, swaps, the schedule check...) to admins.
--
-- Seed: today's copy for all 21 templates, translated by hand from each
-- .tsx. A unit test (src/lib/email/templates/seed.test.tsx) renders every
-- seeded row and the old component with the same sample props and checks the
-- plain text matches, so the move changes no words.
--
-- Also: the suggestion kind email_template.edit (Pyre Agent suggesting new
-- words for one of these, against its revision), with the target and result
-- type email_template (its id is the template key).

-- ---------------------------------------------------------------------------
-- email_templates
-- ---------------------------------------------------------------------------

create table public.email_templates (
  key text primary key check (key ~ '^[a-z][a-z-]{1,47}$'),
  subject text not null check (char_length(subject) between 1 and 400),
  preheader text not null default '' check (char_length(preheader) <= 400),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  revision integer not null default 1 check (revision > 0),
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.email_templates is
  'The words of the coded emails (subject, preheader, blocks), edited on /admin/email-templates; validated by the integrations app (src/lib/email/templates/schema.ts). A missing or invalid row sends the code version.';

alter table public.email_templates enable row level security;

create policy "email template editors can select templates"
  on public.email_templates for select
  to authenticated
  using (public.has_page('/admin/email-templates'));

create policy "email template editors can insert templates"
  on public.email_templates for insert
  to authenticated
  with check (public.has_page('/admin/email-templates'));

create policy "email template editors can update templates"
  on public.email_templates for update
  to authenticated
  using (public.has_page('/admin/email-templates'))
  with check (public.has_page('/admin/email-templates'));

create policy "email template editors can delete templates"
  on public.email_templates for delete
  to authenticated
  using (public.has_page('/admin/email-templates'));

create trigger email_templates_set_updated_at
  before update on public.email_templates
  for each row execute function public.set_updated_at();

grant select, insert, update, delete on table public.email_templates to service_role;

-- ---------------------------------------------------------------------------
-- email_template_revisions
-- ---------------------------------------------------------------------------

create table public.email_template_revisions (
  id uuid primary key default gen_random_uuid(),
  template_key text not null references public.email_templates (key) on delete cascade,
  revision integer not null check (revision > 0),
  subject text not null,
  preheader text not null default '',
  content jsonb not null,
  edited_by text,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (template_key, revision)
);

comment on table public.email_template_revisions is
  'A snapshot of an email template''s words per save (history on /admin/email-templates/<key>).';

alter table public.email_template_revisions enable row level security;

create policy "email template editors can select template revisions"
  on public.email_template_revisions for select
  to authenticated
  using (public.has_page('/admin/email-templates'));

create policy "email template editors can insert template revisions"
  on public.email_template_revisions for insert
  to authenticated
  with check (public.has_page('/admin/email-templates'));

grant select, insert, update, delete on table public.email_template_revisions to service_role;

-- ---------------------------------------------------------------------------
-- Seed: today's words, from the code templates
-- ---------------------------------------------------------------------------

insert into public.email_templates (key, subject, preheader, content)
select t.key, t.subject, t.preheader, t.content
from jsonb_to_recordset($seed$[
  {
    "key": "confirmation",
    "subject": "You're booked: {{sessionTitle}}{{#if timeLabel}} · {{dateLabel}}{{/if}}",
    "preheader": "{{#if timeLabel}}{{dateLabel}} · {{timeLabel}} · {{venueAddress}}{{else}}You're booked for {{sessionTitle}}{{/if}}",
    "content": {
      "background": "auto",
      "blocks": [
        {
          "type": "heading",
          "text": "{{heading}}"
        },
        {
          "type": "paragraph",
          "text": "Hi {{firstName}}, you're all set for {{sessionTitle}}."
        },
        {
          "type": "paragraph",
          "text": "{{intro}}"
        },
        {
          "type": "paragraph",
          "text": "**Need to add someone to your reservation, change your time slot or cancel? Just reply to this email.**"
        },
        {
          "type": "paragraph",
          "text": "*Cancel at least 2 hours before your start time and your credits go straight back to your account.*"
        },
        {
          "type": "slot",
          "name": "booking-details"
        },
        {
          "type": "slot",
          "name": "session-image"
        },
        {
          "type": "slot",
          "name": "faqs"
        }
      ]
    }
  },
  {
    "key": "partner-verification-request",
    "subject": "Membership check: {{customerName}} - Pyre x {{partnerName}}",
    "preheader": "Is {{customerName}} a {{partnerName}} member?",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Membership check from Pyre"
        },
        {
          "type": "paragraph",
          "text": "{{customerName}} asked for the {{partnerName}} member discount at Pyre. If they're an active member, one click below verifies them and they'll get their discount automatically at our checkout."
        },
        {
          "type": "paragraph",
          "text": "**Name:** {{customerName}}\n**Email:** {{customerEmail}}{{#if customerPhone}}\n**Phone:** {{customerPhone}}{{/if}}{{#if partnerMemberEmail}}\n**Email on their {{partnerName}} account:** {{partnerMemberEmail}}{{/if}}"
        },
        {
          "type": "button",
          "label": "Confirm - they're a member",
          "url": "{{confirmUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "button",
          "label": "Not a member? Let us know",
          "url": "{{denyUrl}}",
          "color": "creme",
          "style": "link",
          "fullWidth": false
        },
        {
          "type": "divider"
        },
        {
          "type": "paragraph",
          "text": "{{#if otherRecipientCount}}We sent this to {{otherRecipientCount}} other {{#if otherRecipientIsOne}}person{{else}}people{{/if}} on your team as well — whoever gets to it first is enough, no need to coordinate.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "These links expire in {{expiresDays}} days. Questions? Just reply to this email."
        },
        {
          "type": "signoff",
          "text": "Thanks! Wes + Julien, Pyre Sauna"
        }
      ]
    }
  },
  {
    "key": "partner-verified",
    "subject": "You're verified - {{discountPercent}}% off at Pyre",
    "preheader": "Your {{partnerName}} discount at Pyre is live",
    "content": {
      "background": "trees",
      "blocks": [
        {
          "type": "heading",
          "text": "You're verified, {{firstName}}"
        },
        {
          "type": "paragraph",
          "text": "{{partnerName}} confirmed your membership, so your {{discountPercent}}% discount on sessions and credit packs is now live at Pyre."
        },
        {
          "type": "paragraph",
          "text": "Just sign up for a session with the same email you used to verify, and the discount comes off automatically at checkout."
        },
        {
          "type": "button",
          "label": "Book a session",
          "url": "{{bookUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "signoff",
          "text": "See you in the heat. Wes + Julien"
        }
      ]
    }
  },
  {
    "key": "partner-denied",
    "subject": "About your Pyre partner discount request",
    "preheader": "About your Pyre partner discount request",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "About your discount request, {{firstName}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if denied}}We checked with {{partnerName}} and they couldn't match your request to an active membership, so we weren't able to set up the partner discount this time.{{else}}We weren't able to get your membership confirmed with {{partnerName}} in time, so your request has expired. This is usually just a slow inbox on their end - feel free to submit again.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "If you think this is a mistake - maybe your {{partnerName}} account uses a different email - just reply to this email and we'll sort it out."
        },
        {
          "type": "signoff",
          "text": "Either way, we'd love to have you in the sauna. Wes + Julien"
        }
      ]
    }
  },
  {
    "key": "partner-reconciliation",
    "subject": "Quarterly member check - Pyre x {{partnerName}}",
    "preheader": "Quarterly member check - {{memberCount}} verified at Pyre",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Quarterly member check ({{quarterLabel}})"
        },
        {
          "type": "paragraph",
          "text": "These {{partnerName}} members currently get the partner discount at Pyre. Could you skim the list and reply with anyone who's no longer a member? If everyone checks out, no reply needed."
        },
        {
          "type": "slot",
          "name": "members"
        },
        {
          "type": "signoff",
          "text": "Thanks for keeping this easy - and for sending your people our way. Wes + Julien, Pyre Sauna"
        }
      ]
    }
  },
  {
    "key": "partner-member-confirm",
    "subject": "Confirm your {{partnerName}} member perk",
    "preheader": "Confirm to send your Pyre membership to {{partnerName}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "One click to claim your {{partnerName}} perk"
        },
        {
          "type": "paragraph",
          "text": "You asked us to let {{partnerName}} know you're a Pyre member, so you can get {{memberPerk}}."
        },
        {
          "type": "paragraph",
          "text": "Click below and we'll check your membership. If it's active, we'll email {{partnerName}} your name, this email address, and the name of your membership. Nothing is shared until you click."
        },
        {
          "type": "button",
          "label": "Send my membership to {{partnerName}}",
          "url": "{{confirmUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "paragraph",
          "text": "This link expires in {{expiresDays}} days. Didn't ask for this? Ignore this email and nothing happens."
        },
        {
          "type": "signoff",
          "text": "See you in the heat. Wes + Julien"
        }
      ]
    }
  },
  {
    "key": "partner-member-verified",
    "subject": "Verified Pyre member: {{memberName}} - Pyre x {{partnerName}}",
    "preheader": "{{memberName}} is an active Pyre member",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Verified Pyre member"
        },
        {
          "type": "paragraph",
          "text": "{{memberName}} asked us to confirm their Pyre membership for {{partnerName}}. We checked, and it is active, so they qualify for your Pyre member perk: {{memberPerk}}."
        },
        {
          "type": "paragraph",
          "text": "**Name:** {{memberName}}\n**Email:** {{memberEmail}}\n**Membership:** {{membershipName}}{{#if memberSince}}\n**Member since:** {{memberSince}}{{/if}}\n**Valid through:** {{#if validThrough}}{{validThrough}}{{else}}Ongoing (renews monthly){{/if}}\n**Checked:** {{verifiedAt}}"
        },
        {
          "type": "divider"
        },
        {
          "type": "paragraph",
          "text": "Nothing to click. The member confirmed this request from their own inbox before we sent it. Questions, or think something's off? Just reply to this email."
        },
        {
          "type": "signoff",
          "text": "Thanks! Wes + Julien, Pyre Sauna"
        }
      ]
    }
  },
  {
    "key": "referral-redeemed",
    "subject": "{{referrerName}} gave you {{discountPercent}}% off at Pyre",
    "preheader": "Your {{discountPercent}}% off first session at Pyre",
    "content": {
      "background": "trees",
      "blocks": [
        {
          "type": "heading",
          "text": "Welcome, {{firstName}}"
        },
        {
          "type": "paragraph",
          "text": "{{referrerName}} sent you to us — your {{discountPercent}}% discount on your first session is now live at Pyre."
        },
        {
          "type": "paragraph",
          "text": "Just sign up for a session with this email address and the discount comes off automatically at checkout. No code needed."
        },
        {
          "type": "button",
          "label": "Book your first session",
          "url": "{{bookUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "signoff",
          "text": "See you in the heat. Wes + Julien"
        }
      ]
    }
  },
  {
    "key": "referral-reward-earned",
    "subject": "{{friendFirstName}} booked - your Pyre reward is live",
    "preheader": "Your referral reward at Pyre is live",
    "content": {
      "background": "trees",
      "blocks": [
        {
          "type": "heading",
          "text": "Nice one, {{firstName}}"
        },
        {
          "type": "paragraph",
          "text": "{{friendFirstName}} just booked their first session at Pyre — thanks to you. As a thank-you, a discount on your next session is now live on your account."
        },
        {
          "type": "paragraph",
          "text": "Book with this email address and it comes off automatically at checkout. No code needed."
        },
        {
          "type": "button",
          "label": "Book your next session",
          "url": "{{bookUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "signoff",
          "text": "Keep them coming. Wes + Julien"
        }
      ]
    }
  },
  {
    "key": "lost-found-found",
    "subject": "Did you leave a {{itemLabelLower}} at Pyre?",
    "preheader": "Is this yours? {{itemLabel}} left at Pyre",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Did you leave something behind?"
        },
        {
          "type": "image",
          "src": "{{photoUrl}}",
          "alt": "{{itemLabel}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if firstName}}{{firstName}} — {{itemClause}}{{else}}{{itemClauseCapitalized}}{{/if}} on {{foundDateLabel}} and we're trying to get it back to whoever it belongs to."
        },
        {
          "type": "button",
          "label": "This is mine",
          "url": "{{claimUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "paragraph",
          "text": "{{#if claimUrl}}Tap the button and we'll set it aside for you to pick up on your next visit.{{else}}Reply to this email if it's yours and we'll set it aside for your next visit.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "Anything still unclaimed is donated to {{donationPartner}} — this one goes on {{donateDateLabel}}. If it isn't yours, no need to do anything. ({{reference}})"
        }
      ]
    }
  },
  {
    "key": "lost-found-claimed",
    "subject": "Claimed: {{itemLabel}} ({{reference}})",
    "preheader": "{{claimantLabel}} claimed the {{itemLabelLower}} ({{reference}})",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Someone claimed a lost item"
        },
        {
          "type": "paragraph",
          "text": "{{claimantLabel}} says the {{itemLabelLower}} is theirs. Set it aside — they'll collect it on their next visit."
        },
        {
          "type": "paragraph",
          "text": "**Item:** {{itemLabel}} ({{reference}})\n**Claimed by:** {{claimantEmail}}{{#if sessionLabel}}\n**Was in:** {{sessionLabel}}{{/if}}"
        },
        {
          "type": "button",
          "label": "Open the item",
          "url": "{{itemUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "paragraph",
          "text": "Check the description on the record against what they describe before handing it over, then mark it picked up."
        }
      ]
    }
  },
  {
    "key": "sub-request-notice",
    "subject": "{{#if emergency}}[Emergency] {{/if}}{{staffName}} needs a sub: {{shiftLabel}} on {{dateLabel}}",
    "preheader": "{{staffName}} needs a sub: {{shiftLabel}} on {{dateLabel}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{staffName}} requested a sub"
        },
        {
          "type": "paragraph",
          "text": "{{staffName}} asked for a sub on the {{shiftLabel}} shift, {{dateLabel}} ({{timeLabel}}). The date is logged in their time off, and they stay on the shift until someone takes it."
        },
        {
          "type": "paragraph",
          "text": "{{#if emergency}}They marked this an emergency.{{/if}}{{#if reason}}\nReason: {{reason}}{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if notifiedCount}}{{notifiedCount}} available {{#if notifiedIsOne}}person was{{else}}people were{{/if}} emailed a one-click link to take the shift — you'll get another email when someone does.{{else}}Nobody else is available that day, so this one needs your help to cover.{{/if}}"
        },
        {
          "type": "button",
          "label": "Open the schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "sub-open-notice",
    "subject": "Can you cover {{shiftLabel}} on {{dateLabel}}?",
    "preheader": "Can you cover {{shiftLabel}} on {{dateLabel}}?",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Can you cover a shift, {{firstName}}?"
        },
        {
          "type": "paragraph",
          "text": "{{requesterName}} needs a sub for the {{shiftLabel}} shift on {{dateLabel}} ({{timeLabel}}), and you're marked available that day."
        },
        {
          "type": "paragraph",
          "text": "{{#if emergency}}They marked it an emergency.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "If you can take it, click below — first come, first served. The shift moves to you right away and the schedule updates for everyone."
        },
        {
          "type": "button",
          "label": "I'll take this shift",
          "url": "{{claimUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "paragraph",
          "text": "Can't make it? No need to do anything. You can also check the full [schedule board]({{scheduleUrl}}) first."
        }
      ]
    }
  },
  {
    "key": "sub-claimed-notice",
    "subject": "{{takerName}} is covering {{shiftLabel}} on {{dateLabel}}",
    "preheader": "{{takerName}} is covering {{shiftLabel}} on {{dateLabel}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{#if untrainedDuties}}Sub found — one duty needs a home{{else}}Sub found — no action needed{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{takerName}} took {{requesterName}}'s {{shiftLabel}} shift on {{dateLabel}} ({{timeLabel}}). The schedule already shows the swap."
        },
        {
          "type": "paragraph",
          "text": "{{#if untrainedDuties}}{{takerName}} isn't trained on {{untrainedDuties}}, so it wasn't carried over. Give it to someone else on the shift.{{/if}}"
        },
        {
          "type": "button",
          "label": "Open the schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "sub-swap-offer-notice",
    "subject": "{{offererName}} offered to swap shifts: {{shiftLabel}} on {{dateLabel}}",
    "preheader": "{{offererName}} offered to swap shifts with you",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{offererName}} offered you a swap, {{firstName}}"
        },
        {
          "type": "paragraph",
          "text": "Instead of just taking your {{shiftLabel}} shift on {{dateLabel}} ({{timeLabel}}), {{offererName}} is offering a trade: they take that shift, and you take their {{offeredShiftLabel}} shift on {{offeredDateLabel}} ({{offeredTimeLabel}})."
        },
        {
          "type": "paragraph",
          "text": "{{#if note}}They added: \"{{note}}\"{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "Nothing changes until you accept. If you'd rather hold out for someone to take the shift outright, decline and your sub request stays open."
        },
        {
          "type": "button",
          "label": "Accept or decline on the schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "sub-swap-accepted-notice",
    "subject": "{{offererName}} and {{requesterName}} swapped: {{shiftLabel}} on {{dateLabel}}",
    "preheader": "{{offererName}} and {{requesterName}} swapped shifts",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{#if anyUntrained}}Shifts swapped — a duty needs a home{{else}}Shifts swapped — no action needed{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{requesterName}} accepted {{offererName}}'s swap offer. {{offererName}} now has the {{shiftLabel}} shift on {{dateLabel}} ({{timeLabel}}), and {{requesterName}} has the {{offeredShiftLabel}} shift on {{offeredDateLabel}} ({{offeredTimeLabel}}). The schedule already shows both changes."
        },
        {
          "type": "paragraph",
          "text": "{{#if untrainedDuties}}{{offererName}} isn't trained on {{untrainedDuties}}, so it wasn't carried over on {{dateLabel}}. Give it to someone else on that shift.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if untrainedOfferedDuties}}{{requesterName}} isn't trained on {{untrainedOfferedDuties}}, so it wasn't carried over on {{offeredDateLabel}}. Give it to someone else on that shift.{{/if}}"
        },
        {
          "type": "button",
          "label": "Open the schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "weekly-shifts",
    "subject": "Your shifts this week — {{weekLabel}}",
    "preheader": "{{#if shiftCount}}{{shiftCount}} {{#if shiftIsOne}}shift{{else}}shifts{{/if}} this week ({{weekLabel}}){{else}}{{dutyCount}} off-shift {{#if dutyIsOne}}duty{{else}}duties{{/if}} this week ({{weekLabel}}){{/if}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "Your week, {{firstName}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if shiftCount}}{{#if shiftIsOne}}You're on 1 shift{{else}}You're on {{shiftCount}} shifts{{/if}} for {{weekLabel}} — {{totalHours}} hours total{{#if dutyCount}}, plus {{dutyCount}} off-shift {{#if dutyIsOne}}duty{{else}}duties{{/if}}{{/if}}. Tap any shift to open it on the schedule board.{{else}}No shifts for {{weekLabel}}, but you're down for {{dutyCount}} off-shift {{#if dutyIsOne}}duty{{else}}duties{{/if}}. Tap one to open its day on the schedule board.{{/if}}"
        },
        {
          "type": "slot",
          "name": "shifts"
        },
        {
          "type": "button",
          "label": "See the full schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        },
        {
          "type": "paragraph",
          "text": "Need a change? Request a sub from the shift on the board and whoever's free that day gets asked automatically."
        },
        {
          "type": "divider"
        },
        {
          "type": "paragraph",
          "text": "## Your time off"
        },
        {
          "type": "slot",
          "name": "time-off"
        },
        {
          "type": "paragraph",
          "text": "The schedule for {{upcomingRangeLabel}} gets set next. If you'll be away any of those days and it isn't listed above, add it now so we plan around it."
        },
        {
          "type": "button",
          "label": "Add time off",
          "url": "{{availabilityUrl}}",
          "color": "creme",
          "style": "outline",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "shift-request-decision",
    "subject": "{{#if approved}}You're on: {{shiftLabel}} on {{dateLabel}}{{else}}Shift request update: {{shiftLabel}} on {{dateLabel}}{{/if}}",
    "preheader": "{{#if approved}}You're on: {{shiftLabel}} on {{dateLabel}}{{else}}Your {{shiftLabel}} request on {{dateLabel}} was closed{{/if}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{#if approved}}You're on the schedule{{else}}Shift request closed{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if approved}}Hi {{firstName}} — your request to work {{shiftLabel}} on {{dateLabel}} was approved. You're on for {{timeLabel}}.{{else}}Hi {{firstName}} — your request to work {{shiftLabel}} on {{dateLabel}} ({{timeLabel}}) wasn't approved this time; the shift was likely covered another way. Keep an eye on the board for other open shifts.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if reasonNote}}{{#if approved}}Note from the manager{{else}}Reason{{/if}}: {{reasonNote}}{{/if}}"
        },
        {
          "type": "button",
          "label": "Open the schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "hours-change-decision",
    "subject": "{{#if approved}}Hours updated: {{shiftLabel}} on {{dateLabel}}{{else}}Hours change update: {{shiftLabel}} on {{dateLabel}}{{/if}}",
    "preheader": "{{#if approved}}Hours updated: {{shiftLabel}} on {{dateLabel}}, {{timeLabel}}{{else}}Your hours change for {{shiftLabel}} on {{dateLabel}} wasn't approved{{/if}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{#if approved}}Your hours were updated{{else}}Hours change not approved{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if approved}}Hi {{firstName}} — your change to {{shiftLabel}} on {{dateLabel}} was approved. You're now on for {{timeLabel}} (was {{fromTimeLabel}}).{{else}}Hi {{firstName}} — your request to change {{shiftLabel}} on {{dateLabel}} to {{timeLabel}} wasn't approved. Your hours stay {{fromTimeLabel}}.{{/if}}"
        },
        {
          "type": "paragraph",
          "text": "{{#if reasonNote}}{{#if approved}}Note from the manager{{else}}Reason{{/if}}: {{reasonNote}}{{/if}}"
        },
        {
          "type": "button",
          "label": "Open the schedule",
          "url": "{{scheduleUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "incident-reported",
    "subject": "{{severityLabel}} incident: {{categoryLabel}} in the {{areaLabel}} ({{reference}})",
    "preheader": "{{severityLabel}} incident at Pyre: {{categoryLabel}} ({{reference}})",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "{{severityLabel}} incident — {{categoryLabel}}"
        },
        {
          "type": "paragraph",
          "text": "{{reportedByLabel}} filed report {{reference}}."
        },
        {
          "type": "slot",
          "name": "details"
        },
        {
          "type": "paragraph",
          "text": "**What staff did:** {{immediateActions}}"
        },
        {
          "type": "button",
          "label": "Open the full report",
          "url": "{{incidentUrl}}",
          "color": "red",
          "style": "filled",
          "fullWidth": false
        }
      ]
    }
  },
  {
    "key": "schedule-lint",
    "subject": "Schedule check: {{subjectSummary}}",
    "preheader": "Schedule check through {{horizonLabel}}: {{summary}}",
    "content": {
      "background": "clouds",
      "blocks": [
        {
          "type": "heading",
          "text": "The Momence schedule needs a look"
        },
        {
          "type": "paragraph",
          "text": "Checked through {{horizonLabel}}: {{summary}}. Each title opens the session in Momence; this email changes nothing on its own. You will not hear about the same list twice — the next email comes when something on it changes."
        },
        {
          "type": "paragraph",
          "text": "{{#if resolvedCount}}{{resolvedCount}} {{#if resolvedIsOne}}finding{{else}}findings{{/if}} marked resolved and left out of this list. They are on the schedule lint page, where they can be reopened.{{/if}}"
        },
        {
          "type": "slot",
          "name": "overlaps"
        },
        {
          "type": "slot",
          "name": "fixes"
        },
        {
          "type": "slot",
          "name": "notices"
        }
      ]
    }
  }
]$seed$::jsonb)
  as t(key text, subject text, preheader text, content jsonb);

insert into public.email_template_revisions
  (template_key, revision, subject, preheader, content, edited_by, note)
select key, revision, subject, preheader, content, null, 'Moved from the code template'
from public.email_templates;

-- ---------------------------------------------------------------------------
-- The suggestion kind, from the latest list (20261216164009), plus one
-- ---------------------------------------------------------------------------

alter table public.agent_suggestions
  drop constraint agent_suggestions_kind_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_kind_check
  check (kind in (
    'board_card.create',
    'board_card.comment',
    'sop.edit',
    'sop.create',
    'shift_assignment.update',
    'inventory.count',
    'inventory.create',
    'inventory_order.receive',
    'message.create',
    'message.edit',
    'journey.create',
    'journey.edit',
    'newsletter.create',
    'newsletter.edit',
    'campaign.create',
    'campaign.edit',
    'email_template.edit'
  ));

alter table public.agent_suggestions
  drop constraint agent_suggestions_target_type_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_target_type_check
  check (target_type in (
    'board_card', 'sop', 'shift_assignment', 'inventory_item', 'admin_message',
    'inventory_order', 'journey', 'newsletter', 'utm_campaign', 'email_template'
  ));
alter table public.agent_suggestions
  drop constraint agent_suggestions_result_type_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_result_type_check
  check (result_type in (
    'board_card', 'board_event', 'sop', 'sop_version', 'shift_assignment',
    'inventory_item', 'admin_message', 'inventory_order', 'journey',
    'newsletter', 'utm_campaign', 'email_template'
  ));
