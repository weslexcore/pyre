-- Naming Pyre Agent in a task comment. A comment on a card that names the
-- agent (@pyre by default; the name is the pyre_agent.mentionHandle setting)
-- opens a Pyre Agent conversation as the person who wrote it, with the task
-- and its thread as context, and the agent's answer is posted back on the
-- card as a comment of its own (board_events.actor = 'pyre-agent').
--
-- One row per comment that named it: who asked, the conversation it opened,
-- how it went, and the comment it answered with. The row is what the agent
-- reports back against when its turn ends (apps/integrations
-- /api/agent/card-mentions), and what lets the thread say a reply is on its
-- way. A run the agent never reports on is settled by the hourly cron tick.
--
-- Access is enforced in the app (a card's comments follow its board's
-- grants, and the conversation runs with the asker's own access); app access
-- is service-role, so the policies below are the admin-only convention the
-- other pyre_agent_* tables follow.

create table public.pyre_agent_card_mentions (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references public.board_cards (id) on delete cascade,
  -- The comment that named the agent.
  event_id uuid not null references public.board_events (id) on delete cascade,
  -- Session email of the person who wrote it; the conversation runs as them.
  asker_email text not null check (char_length(asker_email) between 3 and 320),
  -- running → answered | failed.
  status text not null default 'running'
    check (status in ('running', 'answered', 'failed')),
  -- The Pyre Agent conversation; null when it failed before opening one.
  session_id text check (session_id is null or char_length(session_id) <= 200),
  -- The comment the agent answered with.
  reply_event_id uuid references public.board_events (id) on delete set null,
  error text check (error is null or char_length(error) <= 1000),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  constraint pyre_agent_card_mentions_finished_check
    check ((status = 'running') = (finished_at is null))
);

-- A comment starts the agent at most once.
create unique index pyre_agent_card_mentions_event_key
  on public.pyre_agent_card_mentions (event_id);

-- The thread asks whether a reply is on its way.
create index pyre_agent_card_mentions_card_running_idx
  on public.pyre_agent_card_mentions (card_id)
  where status = 'running';

-- The tick settles what the agent never reported on.
create index pyre_agent_card_mentions_running_idx
  on public.pyre_agent_card_mentions (started_at)
  where status = 'running';

alter table public.pyre_agent_card_mentions enable row level security;

create policy "admins can select pyre agent card mentions"
  on public.pyre_agent_card_mentions for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent card mentions"
  on public.pyre_agent_card_mentions for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can update pyre agent card mentions"
  on public.pyre_agent_card_mentions for update
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_card_mentions to service_role;

comment on table public.pyre_agent_card_mentions is
  'Each task comment that named Pyre Agent: who asked, the conversation it opened as them, whether it answered or failed, and the comment it replied with.';
