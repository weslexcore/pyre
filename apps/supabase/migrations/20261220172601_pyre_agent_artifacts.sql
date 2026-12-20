-- Artifacts: pages Pyre Agent builds for a person out of HTML, CSS and
-- JavaScript. A dashboard, a document, a plan, a tracker: anything the chat's
-- markdown answer cannot carry. One is made in a conversation and shows there;
-- until someone keeps it (saved_at) it lives only in that conversation. Kept
-- ones are listed on /admin/ask/artifacts, where their owner comes back to
-- them and shares them.
--
-- The page is stored whole (html) and drawn in a sandboxed frame with no
-- network of its own. What makes a dashboard live is that its script asks the
-- dashboard for data each time it is opened (apps/integrations
-- lib/pyre-agent/artifact-data.ts), and every read is answered with the
-- access of whoever is looking, never the owner's: sharing an artifact shares
-- the page, not the owner's grants.
--
-- Sharing: with named people (pyre_agent_artifact_shares), or with everyone
-- who holds the Pyre Agent page (shared_with_staff). People it is shared with
-- look; only its owner changes it, by asking the agent.
--
-- Written by /api/agent/pyre (the agent's create and update, as the person in
-- the conversation) and /api/admin/agent-artifacts (keep, rename, share,
-- delete). App access is service-role and scoped in the app; the policies
-- below are the admin-only convention the other Pyre Agent tables follow.

create table public.pyre_agent_artifacts (
  id uuid primary key default gen_random_uuid(),
  -- Session email of the person the agent made it for.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  title text not null check (char_length(title) between 1 and 200),
  -- What it is, for the label and the icon; the page itself is free-form.
  kind text not null default 'page' check (kind in ('dashboard', 'document', 'page')),
  -- The whole page: markup, styles and scripts, without <html> or <head>.
  html text not null check (char_length(html) between 1 and 400000),
  -- Goes up by one on every change to the page, so an open copy knows to redraw.
  version integer not null default 1 check (version >= 1),
  -- The agent session it was made in (null if that is ever lost). The people
  -- in that conversation can open it there even before it is kept.
  session_id text check (session_id is null or char_length(session_id) between 1 and 200),
  -- When it was kept. Null: it belongs to its conversation only.
  saved_at timestamptz,
  -- Shared with everyone who holds the Pyre Agent page.
  shared_with_staff boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A person's own, newest first, for the library and the agent's list.
create index pyre_agent_artifacts_owner_idx
  on public.pyre_agent_artifacts (owner_email, updated_at desc);

-- The ones a conversation made.
create index pyre_agent_artifacts_session_idx
  on public.pyre_agent_artifacts (session_id)
  where session_id is not null;

create trigger pyre_agent_artifacts_set_updated_at
  before update on public.pyre_agent_artifacts
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_artifacts enable row level security;

create policy "admins can select pyre agent artifacts"
  on public.pyre_agent_artifacts for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent artifacts"
  on public.pyre_agent_artifacts for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can update pyre agent artifacts"
  on public.pyre_agent_artifacts for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "admins can delete pyre agent artifacts"
  on public.pyre_agent_artifacts for delete
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_artifacts to service_role;

comment on table public.pyre_agent_artifacts is
  'Pages Pyre Agent built for a person (dashboards, documents) as HTML drawn in a sandboxed frame. saved_at null: it lives only in the conversation that made it. Live data is read with the viewer''s own access.';

-- Who a kept artifact is shared with, by name.
create table public.pyre_agent_artifact_shares (
  artifact_id uuid not null references public.pyre_agent_artifacts (id) on delete cascade,
  -- Session email of the person it is shared with.
  shared_with_email text not null check (char_length(shared_with_email) between 3 and 320),
  -- Session email of the owner who shared it.
  shared_by text not null check (char_length(shared_by) between 3 and 320),
  created_at timestamptz not null default now(),
  primary key (artifact_id, shared_with_email)
);

-- "Shared with me", for a person's library.
create index pyre_agent_artifact_shares_with_idx
  on public.pyre_agent_artifact_shares (shared_with_email);

alter table public.pyre_agent_artifact_shares enable row level security;

create policy "admins can select pyre agent artifact shares"
  on public.pyre_agent_artifact_shares for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent artifact shares"
  on public.pyre_agent_artifact_shares for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can delete pyre agent artifact shares"
  on public.pyre_agent_artifact_shares for delete
  to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.pyre_agent_artifact_shares to service_role;

comment on table public.pyre_agent_artifact_shares is
  'Who a Pyre Agent artifact is shared with. The people listed open it and see it update; its live data is read with their own access.';

-- Whether the signed-in person may watch an artifact for changes: its owner,
-- someone it is shared with (by name, or as staff holding Pyre Agent), or
-- someone in the shared conversation that made it. Security definer, because
-- none of these tables is readable by staff directly. The app makes the same
-- decision for every read (lib/pyre-agent/artifacts.ts artifactRole).
create or replace function public.may_follow_pyre_artifact(p_artifact_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.pyre_agent_artifacts a
    where a.id = p_artifact_id
      and (
        a.owner_email = lower((select auth.jwt() ->> 'email'))
        or exists (
          select 1
          from public.pyre_agent_artifact_shares s
          where s.artifact_id = a.id
            and s.shared_with_email = lower((select auth.jwt() ->> 'email'))
        )
        or (a.shared_with_staff and public.has_page('/admin/ask'))
        or (
          a.session_id is not null
          and exists (
            select 1
            from public.pyre_agent_conversation_shares cs
            where cs.conversation_id = coalesce(
                (
                  select l.conversation_id
                  from public.pyre_agent_session_links l
                  where l.session_id = a.session_id
                ),
                a.session_id
              )
              and lower((select auth.jwt() ->> 'email')) in (cs.owner_email, cs.shared_with_email)
          )
        )
      )
  );
$$;

comment on function public.may_follow_pyre_artifact(uuid) is
  'Whether the signed-in person may open the Pyre Agent artifact: who may listen on its Realtime topic pyre-artifact:<id>.';

revoke all on function public.may_follow_pyre_artifact(uuid) from public;
grant execute on function public.may_follow_pyre_artifact(uuid) to authenticated;

-- An open copy redraws when the page changes. Broadcast from the database,
-- like the other live pages; realtime.send() swallows its own errors, so an
-- outage never fails the write. The message carries no content: the copy
-- reads the artifact again through the app, which checks access again.
create or replace function public.pyre_agent_artifacts_broadcast()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform realtime.send(
    jsonb_build_object('id', new.id, 'version', new.version),
    'changed',
    'pyre-artifact:' || new.id::text,
    true
  );
  return null;
end;
$$;

comment on function public.pyre_agent_artifacts_broadcast() is
  'AFTER trigger on pyre_agent_artifacts: broadcasts {id, version} on the private Realtime topic pyre-artifact:<id> when the page or its title changes, so open copies read it again.';

create trigger pyre_agent_artifacts_broadcast
  after update of html, title, version on public.pyre_agent_artifacts
  for each row execute function public.pyre_agent_artifacts_broadcast();

create policy "people who may open a pyre agent artifact receive its broadcasts"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.topic() like 'pyre-artifact:%'
    and substring(realtime.topic() from 15) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.may_follow_pyre_artifact(substring(realtime.topic() from 15)::uuid)
  );
