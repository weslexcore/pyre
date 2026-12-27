-- Artifacts: sections on /admin/ask/artifacts, like the routines'
-- (pyre_agent_routine_sections).
--
-- They are each person's own. A person files the artifacts they kept and the
-- ones shared with them alike, so where one sits is a row per person here
-- rather than a column on the artifact: nobody rearranges anyone else's page,
-- and the artifact itself is not changed by being moved.

create table public.pyre_agent_artifact_sections (
  id uuid primary key default gen_random_uuid(),
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  name text not null check (length(btrim(name)) > 0 and char_length(name) <= 60),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pyre_agent_artifact_sections_name_key unique (owner_email, name)
);

comment on table public.pyre_agent_artifact_sections is
  'Named, ordered headings a person groups the artifacts in their own library under (pyre_agent_artifact_places).';

create trigger pyre_agent_artifact_sections_set_updated_at
  before update on public.pyre_agent_artifact_sections
  for each row execute function public.set_updated_at();

create table public.pyre_agent_artifact_places (
  -- Whose library, and which artifact.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  id uuid not null references public.pyre_agent_artifacts (id) on delete cascade,
  section_id uuid references public.pyre_agent_artifact_sections (id) on delete set null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (owner_email, id)
);

comment on table public.pyre_agent_artifact_places is
  'Where a person filed an artifact (id) in their own library. No row, or sort_order 0: never placed, so ahead of the placed ones.';

create index pyre_agent_artifact_places_artifact_idx on public.pyre_agent_artifact_places (id);
create index pyre_agent_artifact_places_section_idx
  on public.pyre_agent_artifact_places (section_id);

alter table public.pyre_agent_artifact_sections enable row level security;
alter table public.pyre_agent_artifact_places enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select pyre agent artifact sections"
  on public.pyre_agent_artifact_sections for select
  to authenticated
  using (public.is_admin());

create policy "admins can select pyre agent artifact places"
  on public.pyre_agent_artifact_places for select
  to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.pyre_agent_artifact_sections to service_role;
grant select, insert, update, delete on public.pyre_agent_artifact_places to service_role;
