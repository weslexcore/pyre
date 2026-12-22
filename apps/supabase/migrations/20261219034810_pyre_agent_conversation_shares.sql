-- Sharing a Pyre Agent conversation. Its owner can share it with other
-- people who hold the Pyre Agent page; they see it in their own history,
-- read it, and write into it, and each of them sees the other's questions
-- and the answers as they are written.
--
-- A conversation is still its owner's: the audit log rows (knowledge_queries)
-- stay asked_by the owner, because the agent session runs with the access of
-- whoever opened it. So a person it is shared with asks with the owner's
-- access, which is what the share dialog tells the owner. Who actually sent
-- a question is recorded in knowledge_queries.sent_by (null: the owner), by
-- the agent's audit hook from the <sent-by> line the dashboard writes ahead
-- of the question.
--
-- Live updates: a change to a shared conversation's log rows is broadcast on
-- the private Realtime topic pyre-chat:<conversation id>, and the chat
-- refetches. Only its owner and the people it is shared with may listen.
--
-- Written and read by /api/admin/knowledge-history and
-- /api/admin/knowledge-ask (apps/integrations), which enforce who may do
-- what; app access is service-role, so the table policies below are the
-- admin-only convention the other admin tables follow.

create table public.pyre_agent_conversation_shares (
  -- The conversation: its first session's id, as in pyre_agent_session_links.
  conversation_id text not null check (char_length(conversation_id) between 1 and 200),
  -- Session email of the person whose conversation it is.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  -- Session email of the person it is shared with.
  shared_with_email text not null check (char_length(shared_with_email) between 3 and 320),
  created_at timestamptz not null default now(),
  primary key (conversation_id, shared_with_email),
  constraint pyre_agent_conversation_shares_not_self check (shared_with_email <> owner_email)
);

-- "Shared with me", for a person's history list.
create index pyre_agent_conversation_shares_with_idx
  on public.pyre_agent_conversation_shares (shared_with_email);

alter table public.pyre_agent_conversation_shares enable row level security;

create policy "admins can select pyre agent conversation shares"
  on public.pyre_agent_conversation_shares for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent conversation shares"
  on public.pyre_agent_conversation_shares for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can delete pyre agent conversation shares"
  on public.pyre_agent_conversation_shares for delete
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_conversation_shares to service_role;

comment on table public.pyre_agent_conversation_shares is
  'Who a Pyre Agent conversation is shared with. The people listed read it and write into it; the agent answers them with its owner''s access.';

-- Who sent a question, when it was not the conversation's owner.
alter table public.knowledge_queries
  add column sent_by text check (sent_by is null or char_length(sent_by) between 3 and 320);

comment on column public.knowledge_queries.sent_by is
  'Session email of the person who sent this question into a shared conversation, when it was not its owner (asked_by). Null: the owner.';

-- Whether the signed-in person may listen to a conversation's live updates:
-- its owner, or someone it is shared with. Security definer, because the
-- shares table is not readable by staff directly.
create or replace function public.may_follow_pyre_chat(p_conversation_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.pyre_agent_conversation_shares s
    where s.conversation_id = p_conversation_id
      and lower((select auth.jwt() ->> 'email')) in (s.owner_email, s.shared_with_email)
  );
$$;

comment on function public.may_follow_pyre_chat(text) is
  'Whether the signed-in person owns, or is shared on, the Pyre Agent conversation: who may listen on its Realtime topic pyre-chat:<conversation id>.';

revoke all on function public.may_follow_pyre_chat(text) from public;
grant execute on function public.may_follow_pyre_chat(text) to authenticated;

-- Broadcast from the database, like the other live pages: every writer of
-- the log (the agent's audit hook, the dashboard's Stop) is covered, and
-- realtime.send() swallows its own errors, so an outage never fails the
-- write. Only shared conversations broadcast; for the rest this is one
-- indexed lookup per write.
create or replace function public.knowledge_queries_broadcast()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conversation text;
begin
  select coalesce(
    (select l.conversation_id from public.pyre_agent_session_links l where l.session_id = new.session_id),
    new.session_id
  ) into v_conversation;
  if exists (
    select 1 from public.pyre_agent_conversation_shares s where s.conversation_id = v_conversation
  ) then
    perform realtime.send(
      jsonb_build_object('id', new.id, 'op', tg_op, 'status', new.status),
      'changed',
      'pyre-chat:' || v_conversation,
      true
    );
  end if;
  return null;
end;
$$;

comment on function public.knowledge_queries_broadcast() is
  'AFTER trigger on knowledge_queries: for a shared Pyre Agent conversation, broadcasts {id, op, status} on its private Realtime topic pyre-chat:<conversation id> so the other people in it refetch.';

create trigger knowledge_queries_broadcast
  after insert or update of question, status on public.knowledge_queries
  for each row execute function public.knowledge_queries_broadcast();

-- Who may listen: the conversation's owner and the people it is shared with.
create policy "people in a shared pyre agent conversation receive its broadcasts"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.topic() like 'pyre-chat:%'
    and public.may_follow_pyre_chat(substring(realtime.topic() from 11))
  );
