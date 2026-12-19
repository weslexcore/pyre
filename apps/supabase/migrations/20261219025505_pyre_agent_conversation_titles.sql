-- Names for Pyre Agent conversations. Until now a conversation was listed
-- under its first question, cut to fit a row; this keeps a short title a
-- small model writes from the first question and its answer, once, so the
-- history and the chat's top bar can name the conversation by what it is
-- about.
--
-- One row per conversation, written the first time its owner has it open
-- after it has an answer (apps/integrations /api/admin/knowledge-history,
-- lib/knowledge/title.ts). No row means no title yet, and the first question
-- stands in. conversation_id is the conversation's first session, as in
-- pyre_agent_session_links. A routine's conversation keeps the routine's
-- name and gets no row.
--
-- Access is enforced in the app (only the owner's own conversations); app
-- access is service-role, so the policies below are the admin-only
-- convention the other admin tables follow.

create table public.pyre_agent_conversation_titles (
  -- Session email of the person whose conversation it is.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  -- The conversation: its first session's id.
  conversation_id text not null check (char_length(conversation_id) between 1 and 200),
  title text not null check (char_length(title) between 1 and 80),
  -- The model that wrote it.
  model text not null check (char_length(model) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (owner_email, conversation_id)
);

alter table public.pyre_agent_conversation_titles enable row level security;

create policy "admins can select pyre agent conversation titles"
  on public.pyre_agent_conversation_titles for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent conversation titles"
  on public.pyre_agent_conversation_titles for insert
  to authenticated
  with check (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert on public.pyre_agent_conversation_titles to service_role;

comment on table public.pyre_agent_conversation_titles is
  'Short titles a small model wrote for Pyre Agent conversations, one per conversation and owner, shown in the chat history and top bar in place of the first question.';
