-- Artifacts a person pins to the dashboard's home page (/admin), in the
-- order they arrange them by pressing and holding. One row per (person,
-- artifact); the app always writes the whole list, so unpinning deletes the
-- row and positions renumber themselves. Only artifacts the person may open
-- are pinned (the app checks, lib/pyre-agent/artifact-pins), and a deleted
-- artifact takes its pins with it. Losing access later (an unshare) leaves
-- the row, which the home page skips until it is opened to them again.

create table public.pyre_agent_artifact_pins (
  -- Session email of the person who pinned it.
  email text not null check (char_length(email) between 3 and 320),
  artifact_id uuid not null references public.pyre_agent_artifacts (id) on delete cascade,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (email, artifact_id)
);

create index pyre_agent_artifact_pins_artifact_idx
  on public.pyre_agent_artifact_pins (artifact_id);

alter table public.pyre_agent_artifact_pins enable row level security;

-- App access is service-role and scoped to the session's own email in the
-- app; this keeps any direct access to a person's own pins.
create policy "people can select their pinned artifacts"
  on public.pyre_agent_artifact_pins for select
  to authenticated
  using (email = lower((select auth.jwt() ->> 'email')));

grant select, insert, update, delete on public.pyre_agent_artifact_pins to service_role;

comment on table public.pyre_agent_artifact_pins is
  'Pyre Agent artifacts a person pinned to the dashboard home page, in their order (sort_order).';
