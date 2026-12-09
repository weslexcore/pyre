-- Pyre Agent chat: Stop, a queue of follow-ups, and "Send now" (steer).
--
-- 1. public.pyre_agent_queued_messages: messages a person typed while Pyre
--    Agent was still answering. The chat sends them one at a time, in order,
--    each as its own turn, once the running turn ends. The queue lives here,
--    not in eve: eve's own "queue" turn policy may fold several waiting
--    messages into one turn and is not a durable FIFO. Kept per conversation
--    (its first session id, as pyre_agent_session_links names it), so unsent
--    messages are still there when the person comes back to /admin/ask or
--    reopens the dock, in any tab. Read and written by
--    /api/admin/knowledge-queue, always scoped to the caller's own email.
--    Sending one deletes it first (a claim), so two tabs never send the same
--    message.
--
-- 2. knowledge_queries.steers: messages sent into a turn that was already
--    running ("Send now", eve turnPolicy "steer"). eve keeps the turnId for
--    a steer, so the agent's audit hook used to overwrite the turn's question
--    with the steer text. It now keeps the first message as the question and
--    appends later ones here (apps/agents lib/knowledge/audit.ts), so the
--    history, the review log and the chat's reattach matching keep the
--    original question.

create table public.pyre_agent_queued_messages (
  id uuid primary key default gen_random_uuid(),
  -- The conversation (its first session's id) the message is queued in.
  conversation_id text not null check (char_length(conversation_id) between 1 and 200),
  -- Session email of the person whose conversation it is.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  -- Send order within the conversation, lowest first. Not unique: a message
  -- put back at the front takes one below the current lowest.
  position integer not null,
  -- The message as typed (the chat's question limit is 600 characters).
  text text not null check (char_length(text) between 1 and 600),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A conversation's queue, in send order.
create index pyre_agent_queued_messages_conversation_idx
  on public.pyre_agent_queued_messages (owner_email, conversation_id, position, created_at);

create trigger pyre_agent_queued_messages_set_updated_at
  before update on public.pyre_agent_queued_messages
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_queued_messages enable row level security;

-- App access is service-role (bypasses RLS) and checks ownership itself.
-- These policies keep any direct access to the owner's own messages.
create policy "owners can select their queued pyre agent messages"
  on public.pyre_agent_queued_messages for select
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')));

create policy "owners can insert their queued pyre agent messages"
  on public.pyre_agent_queued_messages for insert
  to authenticated
  with check (owner_email = lower((select auth.jwt() ->> 'email')));

create policy "owners can update their queued pyre agent messages"
  on public.pyre_agent_queued_messages for update
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')))
  with check (owner_email = lower((select auth.jwt() ->> 'email')));

create policy "owners can delete their queued pyre agent messages"
  on public.pyre_agent_queued_messages for delete
  to authenticated
  using (owner_email = lower((select auth.jwt() ->> 'email')));

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_queued_messages to service_role;
grant select, insert, update, delete on public.pyre_agent_queued_messages to authenticated;

comment on table public.pyre_agent_queued_messages is
  'Pyre Agent chat messages typed while the agent was answering, waiting to be sent one at a time, in order, each as its own turn. Per conversation and owner; written by /api/admin/knowledge-queue.';

alter table public.knowledge_queries
  add column steers jsonb not null default '[]'::jsonb
    check (jsonb_typeof(steers) = 'array');

comment on column public.knowledge_queries.steers is
  'Messages the asker sent into this turn while it was running ("Send now", eve turnPolicy steer), oldest first: [{ "text": "...", "at": "<timestamptz>" }]. The question column keeps the turn''s first message.';
