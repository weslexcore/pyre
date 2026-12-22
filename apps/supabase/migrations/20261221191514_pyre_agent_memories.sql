-- Pyre Agent: memories.
--
-- 1. pyre_agent_memories: short notes Pyre Agent keeps about one person
--    ("prefers answers in bullet points", "closes on Tuesdays", "counts the
--    towels by the bundle"), read into its prompt at the start of each of
--    their turns. The person browses, adds, edits and deletes them on
--    /admin/ask/settings (/api/admin/agent-memories); the agent only
--    proposes them, through pyre_agent_actions, so a memory it wants to keep
--    waits for Apply unless the person's auto-approve covers that kind.
--    Only their own rows, by login email.
--
-- 2. Three new kinds of proposal: memory.create, memory.update,
--    memory.delete.

create table public.pyre_agent_memories (
  id uuid primary key default gen_random_uuid(),
  -- Login email of the person the memory is about and belongs to (named
  -- owner_email so staff_email_carry_records moves it with an email change).
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  content text not null check (char_length(btrim(content)) between 1 and 500),
  -- Who wrote it last: the person on the settings page, or Pyre Agent (a
  -- proposal that was applied).
  source text not null default 'person' check (source in ('person', 'agent')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index pyre_agent_memories_email_idx
  on public.pyre_agent_memories (owner_email, created_at);

create trigger pyre_agent_memories_set_updated_at
  before update on public.pyre_agent_memories
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_memories enable row level security;

-- App access is service-role and scoped to the session's own email in the
-- app (and in the agents app, which reads them into the prompt); this policy
-- keeps any direct access to a person's own rows.
create policy "people can select their pyre agent memories"
  on public.pyre_agent_memories for select
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')));

grant select, insert, update, delete on public.pyre_agent_memories to service_role;

comment on table public.pyre_agent_memories is
  'What Pyre Agent remembers about one person, read into its prompt on their turns. Browsed and edited on /admin/ask/settings; the agent proposes changes through pyre_agent_actions (memory.create, memory.update, memory.delete).';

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
    'schedule_availability.change',
    'memory.create',
    'memory.update',
    'memory.delete'
  ));
