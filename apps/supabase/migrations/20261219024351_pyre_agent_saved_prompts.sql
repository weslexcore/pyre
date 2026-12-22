-- Saved prompts for the Pyre Agent chat: a request someone wants to run
-- again, kept under a short command name and run by typing /name in the
-- composer. A new conversation offers them ahead of the stock examples, the
-- ones used most recently and most often first, which is what use_count and
-- last_used_at are for (the ranking itself is in apps/integrations
-- lib/pyre-agent/saved-prompts.ts).
--
-- Unlike a routine (pyre_agent_routines) a saved prompt has no schedule: it
-- runs only when its owner asks for it, as an ordinary question in whatever
-- conversation is open. Written and read by /api/admin/knowledge-prompts.
--
-- Access is enforced in the app (service role, scoped to the session email);
-- the policies give an owner their own rows, as the chat's queue table does.

create table public.pyre_agent_saved_prompts (
  id uuid primary key default gen_random_uuid(),
  -- Session email of the person who saved it.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  -- What is typed after the slash: lowercase letters, digits and hyphens.
  command text not null check (command ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  -- The request it sends (the chat's question limit is 600 characters).
  prompt text not null check (char_length(prompt) between 1 and 600),
  -- How many times it has been run, and when last.
  use_count integer not null default 0 check (use_count >= 0),
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pyre_agent_saved_prompts_owner_command_key unique (owner_email, command)
);

create trigger pyre_agent_saved_prompts_set_updated_at
  before update on public.pyre_agent_saved_prompts
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_saved_prompts enable row level security;

create policy "owners can select their saved pyre agent prompts"
  on public.pyre_agent_saved_prompts for select
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')));

create policy "owners can insert their saved pyre agent prompts"
  on public.pyre_agent_saved_prompts for insert
  to authenticated
  with check (owner_email = lower((select auth.jwt() ->> 'email')));

create policy "owners can update their saved pyre agent prompts"
  on public.pyre_agent_saved_prompts for update
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')))
  with check (owner_email = lower((select auth.jwt() ->> 'email')));

create policy "owners can delete their saved pyre agent prompts"
  on public.pyre_agent_saved_prompts for delete
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')));

-- New tables don't inherit the grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_saved_prompts to service_role;
grant select, insert, update, delete on public.pyre_agent_saved_prompts to authenticated;

comment on table public.pyre_agent_saved_prompts is
  'Requests a person saved in the Pyre Agent chat to run again by typing /command. Per owner; use_count and last_used_at rank them in the chat. Written by /api/admin/knowledge-prompts.';
