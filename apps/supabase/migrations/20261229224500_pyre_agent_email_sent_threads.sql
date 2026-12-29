-- Replying to an email Pyre Agent sent (send_email, from a chat or a routine
-- run) carries on the conversation that sent it. Each such email gets a
-- thread of its own (public.pyre_agent_email_threads), as one someone opened
-- by writing to the agent has:
--   started_by: 'email' when someone wrote in, 'agent' when the agent sent
--     the first email. Only the first kind is an email conversation in the
--     history.
--   invited_emails: who the agent sent it to. They may answer into the
--     conversation, which is shared with them once they do.
--   sent_key: which email it was (its session and a digest of its content),
--     so a replayed send finds the thread it already made.
--   sent_md: what the email said, for when its session has ended and the
--     reply opens a new one.

alter table public.pyre_agent_email_threads
  add column started_by text not null default 'email' check (started_by in ('email', 'agent')),
  add column invited_emails text[] not null default '{}'
    check (cardinality(invited_emails) <= 40),
  add column sent_key text unique check (sent_key is null or char_length(sent_key) <= 400),
  add column sent_md text check (sent_md is null or char_length(sent_md) <= 20000);

create index pyre_agent_email_threads_conversation_idx
  on public.pyre_agent_email_threads (conversation_id);

comment on column public.pyre_agent_email_threads.invited_emails is
  'Who Pyre Agent sent the email to that started this thread: they may answer into its conversation. Empty for a thread somebody else started.';
