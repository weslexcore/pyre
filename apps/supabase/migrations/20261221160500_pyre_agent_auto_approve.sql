-- Pyre Agent: auto-approve, and a far longer message limit.
--
-- 1. pyre_agent_preferences: a person's own choice to let Pyre Agent apply the
--    changes it proposes without waiting for Apply (auto_approve), and the
--    kinds of change that always wait for them anyway (always_ask, kinds from
--    apps/integrations src/lib/pyre-agent/types ACTION_KINDS; the app checks
--    them). Applying automatically replays the same dashboard routes as
--    pressing Apply, as the person, under their own grants. The same choice
--    decides whether a change made from an artifact's page asks first.
--
-- 2. pyre_agent_actions.auto_applied: the proposals that were applied that way,
--    so the chat can say so.
--
-- 3. The chat's message limit goes from 600 to 20000 characters: the queued
--    messages and the saved /commands hold the same text, and so does a
--    routine's request.
--
-- 4. A routine can be saved with no schedule (frequency 'manual'): a draft,
--    or one only ever started with Run now. It never has a next run.
--
-- 5. A new kind of proposal: sections on the goals and boards index
--    (board_section.change), new ones, renamed ones, boards moved between.

create table public.pyre_agent_preferences (
  -- Session email of the person the choice belongs to.
  email text primary key check (char_length(email) between 3 and 320),
  auto_approve boolean not null default false,
  always_ask text[] not null default array[
    'board.create',
    'board_section.change',
    'schedule.review',
    'opening_hours.change',
    'schedule_shift.create',
    'schedule_crew.change',
    'schedule_request.decide'
  ]::text[] check (cardinality(always_ask) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger pyre_agent_preferences_set_updated_at
  before update on public.pyre_agent_preferences
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_preferences enable row level security;

-- App access is service-role and scoped to the session's own email in the
-- app; these policies keep any direct access to a person's own row.
create policy "people can select their pyre agent preferences"
  on public.pyre_agent_preferences for select
  to authenticated
  using (email = lower((select auth.jwt() ->> 'email')));

grant select, insert, update on public.pyre_agent_preferences to service_role;

comment on table public.pyre_agent_preferences is
  'A person''s Pyre Agent choices: whether proposed changes apply without asking (auto_approve), and the kinds that always ask (always_ask).';

alter table public.pyre_agent_actions
  add column auto_applied boolean not null default false;

comment on column public.pyre_agent_actions.auto_applied is
  'Applied as soon as it was proposed, because the person had auto-approve on for this kind.';

alter table public.pyre_agent_queued_messages
  drop constraint pyre_agent_queued_messages_text_check;
alter table public.pyre_agent_queued_messages
  add constraint pyre_agent_queued_messages_text_check
  check (char_length(text) between 1 and 20000);

alter table public.pyre_agent_saved_prompts
  drop constraint pyre_agent_saved_prompts_prompt_check;
alter table public.pyre_agent_saved_prompts
  add constraint pyre_agent_saved_prompts_prompt_check
  check (char_length(prompt) between 1 and 20000);

alter table public.pyre_agent_routines
  drop constraint pyre_agent_routines_prompt_check;
alter table public.pyre_agent_routines
  add constraint pyre_agent_routines_prompt_check
  check (length(btrim(prompt)) > 0 and char_length(prompt) <= 20000);

alter table public.pyre_agent_routines
  drop constraint pyre_agent_routines_frequency_check;
alter table public.pyre_agent_routines
  add constraint pyre_agent_routines_frequency_check
  check (frequency in ('daily', 'weekly', 'monthly', 'manual'));

-- A routine with no schedule never has a next run, paused or not.
alter table public.pyre_agent_routines
  drop constraint pyre_agent_routines_paused_check;
alter table public.pyre_agent_routines
  add constraint pyre_agent_routines_paused_check
  check ((enabled and frequency <> 'manual') = (next_run_at is not null));

-- Pyre Agent can propose sections on the goals and boards index: new ones,
-- renamed ones, and boards moved between them (board_section.change).
alter table public.pyre_agent_actions
  drop constraint pyre_agent_actions_kind_check;
alter table public.pyre_agent_actions
  add constraint pyre_agent_actions_kind_check
  check (kind in (
    'board.create',
    'board_card.create',
    'board_card.update',
    'board_card.comment',
    'goal_kpi.measure',
    'board_section.change',
    'inventory.update',
    'inventory.create',
    'inventory_order.create',
    'inventory_order.update',
    'inventory_order.receive',
    'schedule.review',
    'opening_hours.change',
    'schedule_shift.create',
    'schedule_crew.change',
    'schedule_request.decide',
    'schedule_availability.change'
  ));
