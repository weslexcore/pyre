-- Pyre Agent answers an email to everyone on it (apps/integrations
-- src/lib/pyre-agent/inbound-email). Who else that was is kept with the
-- email, because the answer is sent later, when the agent's turn ends.
-- People on the team who hold the Pyre Agent page also have the conversation
-- shared with them (public.pyre_agent_conversation_shares).

alter table public.pyre_agent_inbound_emails
  add column cc_addresses text[] not null default '{}'
    check (cardinality(cc_addresses) <= 40);

comment on column public.pyre_agent_inbound_emails.cc_addresses is
  'Everyone else in the email''s To and Cc, who the agent''s answer is copied to. Empty when the agent was blind copied.';
