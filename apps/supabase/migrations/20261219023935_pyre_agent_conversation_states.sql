-- Archiving and deleting Pyre Agent conversations from the chat's history.
-- The history list is read from the assistant's audit log
-- (knowledge_queries), which admins review at /admin/ask/log, so neither
-- action touches the log: a row here only says how the conversation's owner
-- wants it listed.
--
--   archived  out of the main list, kept under "Archived", restorable. A
--             conversation written into after it was archived (its latest
--             question is newer than updated_at) is listed normally again.
--   deleted   gone from the owner's history for good, and no longer opens.
--
-- No row means a conversation is listed as usual; unarchiving deletes the
-- row. conversation_id is the conversation's first session, as in
-- pyre_agent_session_links. Written and read by
-- /api/admin/knowledge-history (apps/integrations).
--
-- Access is enforced in the app (only the owner's own conversations); app
-- access is service-role, so the policies below are the admin-only
-- convention the other admin tables follow.

create table public.pyre_agent_conversation_states (
  -- Session email of the person whose conversation it is.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  -- The conversation: its first session's id.
  conversation_id text not null check (char_length(conversation_id) between 1 and 200),
  state text not null check (state in ('archived', 'deleted')),
  -- When it was archived or deleted.
  updated_at timestamptz not null default now(),
  primary key (owner_email, conversation_id)
);

alter table public.pyre_agent_conversation_states enable row level security;

create policy "admins can select pyre agent conversation states"
  on public.pyre_agent_conversation_states for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent conversation states"
  on public.pyre_agent_conversation_states for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can update pyre agent conversation states"
  on public.pyre_agent_conversation_states for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "admins can delete pyre agent conversation states"
  on public.pyre_agent_conversation_states for delete
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_conversation_states to service_role;

comment on table public.pyre_agent_conversation_states is
  'How the owner of a Pyre Agent conversation wants it listed in their history: archived (restorable) or deleted (hidden for good). The audit log in knowledge_queries is untouched.';
