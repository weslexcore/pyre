-- Pyre Agent suggests changes to customer email: journeys, newsletter
-- drafts, and marketing campaigns.
--
-- These go through the same suggestion pipeline as SOP and message
-- suggestions (lib/suggestions): filed pending from a Pyre Agent
-- conversation, edited and approved on a card in the chat or in
-- /admin/suggestions. Who may approve one widens for these kinds only: as
-- well as admins and the Suggestions page, whoever holds the page the change
-- lands on (/admin/journeys, /admin/newsletters, /admin/campaigns) decides it
-- in the chat, and applying it checks that grant again (lib/suggestions/kinds).
--
-- The kinds:
--   journey.create     a new journey, created switched off and in test mode
--   journey.edit       a new definition (and name) for a journey, saved
--                      against the revision it was written on
--   newsletter.create  a new newsletter draft; never sent by approving it
--   newsletter.edit    new content for a draft, saved against its
--                      updated_at; never sent by approving it
--   campaign.create    a new campaign in the Campaigns tool, with links
--   campaign.edit      changes to a campaign, and new links on it
--
-- 1. The kind check, from the latest list (20261204155418), plus the six.
-- 2. Target and result types, from the latest lists (20261204163137), plus
--    journey, newsletter and utm_campaign.
-- 3. target_id and result_id become text: a journey's id is its slug and a
--    campaign's id lives in Redis, neither a uuid. Every existing value is a
--    uuid and casts to the same text; nothing else (index, view, function,
--    foreign key) reads these columns.
-- 4. newsletters.suggestion_id: which approved suggestion made a draft, so a
--    retried approval finds the draft its first attempt made instead of
--    making a second one (as admin_messages.suggestion_id does).

-- ---------------------------------------------------------------------------
-- 1. Kinds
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
    'campaign.edit'
  ));

-- ---------------------------------------------------------------------------
-- 2. What a suggestion acts on, and what approving it made
-- ---------------------------------------------------------------------------

alter table public.agent_suggestions
  drop constraint agent_suggestions_target_type_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_target_type_check
  check (target_type in (
    'board_card', 'sop', 'shift_assignment', 'inventory_item', 'admin_message',
    'inventory_order', 'journey', 'newsletter', 'utm_campaign'
  ));
alter table public.agent_suggestions
  drop constraint agent_suggestions_result_type_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_result_type_check
  check (result_type in (
    'board_card', 'board_event', 'sop', 'sop_version', 'shift_assignment',
    'inventory_item', 'admin_message', 'inventory_order', 'journey',
    'newsletter', 'utm_campaign'
  ));

-- ---------------------------------------------------------------------------
-- 3. Ids that are not uuids
-- ---------------------------------------------------------------------------

alter table public.agent_suggestions
  alter column target_id type text using target_id::text,
  alter column result_id type text using result_id::text;

comment on column public.agent_suggestions.target_id is
  'The record the suggestion acts on (see target_type): a uuid for most, a journey id (slug) or a campaign id (Redis) for the email kinds.';
comment on column public.agent_suggestions.result_id is
  'What approving made or changed (see result_type): a uuid for most, a journey id (slug) or a campaign id (Redis) for the email kinds.';

-- ---------------------------------------------------------------------------
-- 4. The suggestion a newsletter draft came from
-- ---------------------------------------------------------------------------

alter table public.newsletters
  add column suggestion_id uuid references public.agent_suggestions (id) on delete set null;

create unique index newsletters_suggestion_idx
  on public.newsletters (suggestion_id)
  where suggestion_id is not null;

comment on column public.newsletters.suggestion_id is
  'The Pyre Agent suggestion an approval made this draft from, if any: a retried approval finds it rather than making another.';
