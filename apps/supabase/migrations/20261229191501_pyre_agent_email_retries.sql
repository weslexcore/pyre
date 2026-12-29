-- What the hourly tick needs to pick up an email to Pyre Agent that stopped
-- half way (apps/integrations src/lib/pyre-agent/inbound-email):
--   thread_token: the token in the address it was sent to, so an email the
--     webhook recorded but never got to process still finds its thread.
--   turn_id: the agent's turn that answers it, so a reply sent later carries
--     that turn's answer and not another's.
--   reply_due_at: when a reply came to be owed. Null once it is sent, or when
--     none is owed. The tick sends again what is still owed.
--   reply_md: what to reply when it is not the agent's answer (no access,
--     busy, or it could not start).

alter table public.pyre_agent_inbound_emails
  add column thread_token text
    check (thread_token is null or char_length(thread_token) between 16 and 64),
  add column turn_id text check (turn_id is null or char_length(turn_id) <= 200),
  add column reply_due_at timestamptz,
  add column reply_md text check (reply_md is null or char_length(reply_md) <= 1000);

create index pyre_agent_inbound_emails_received_idx
  on public.pyre_agent_inbound_emails (received_at)
  where status = 'received';

create index pyre_agent_inbound_emails_reply_due_idx
  on public.pyre_agent_inbound_emails (reply_due_at)
  where reply_due_at is not null;

comment on column public.pyre_agent_inbound_emails.reply_due_at is
  'When a reply to this email came to be owed; null once it is sent, or when none is.';
