-- Pinning Pyre Agent conversations to the top of the chat's history.
--
-- A pin is one person's own: it lists the conversation under "Pinned" in
-- their history and nobody else's, so someone a conversation is shared with
-- can pin it without its owner seeing any difference. That is why this is
-- not a state in pyre_agent_conversation_states, which is the owner's say
-- over the conversation.
--
-- Unpinning deletes the row. So does archiving (for the owner), deleting
-- (for everyone), and leaving or being taken out of a shared conversation.
-- conversation_id is the conversation's first session, as in
-- pyre_agent_session_links. Written and read by
-- /api/admin/knowledge-history (apps/integrations).
--
-- Access is enforced in the app (only conversations the person can open);
-- app access is service-role, so the policies below are the admin-only
-- convention the other admin tables follow.

create table public.pyre_agent_conversation_pins (
  -- Session email of the person who pinned it.
  user_email text not null check (char_length(user_email) between 3 and 320),
  -- The conversation: its first session's id.
  conversation_id text not null check (char_length(conversation_id) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (user_email, conversation_id)
);

-- Deleting a conversation removes everyone's pin on it.
create index pyre_agent_conversation_pins_conversation_idx
  on public.pyre_agent_conversation_pins (conversation_id);

alter table public.pyre_agent_conversation_pins enable row level security;

create policy "admins can select pyre agent conversation pins"
  on public.pyre_agent_conversation_pins for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent conversation pins"
  on public.pyre_agent_conversation_pins for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can delete pyre agent conversation pins"
  on public.pyre_agent_conversation_pins for delete
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_conversation_pins to service_role;

comment on table public.pyre_agent_conversation_pins is
  'Pyre Agent conversations a person pinned to the top of their own history. One row per person and conversation.';
