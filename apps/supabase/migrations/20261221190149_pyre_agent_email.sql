-- Pyre Agent's own mailbox. Staff can email the agent (AGENT_EMAIL_ADDRESS in
-- apps/integrations, received through Resend Inbound) and it answers by
-- email, in the same thread. An email opens a Pyre Agent conversation as the
-- staff member who sent it, with their own access, exactly as a question on
-- the Pyre Agent page does; a reply in the thread continues that
-- conversation.
--
-- Two tables:
--   pyre_agent_email_threads: one per email conversation. Its token rides in
--     the agent's Reply-To address (agent+<token>@…), so a reply finds its
--     conversation without trusting the subject line. Only its owner can
--     continue it.
--   pyre_agent_inbound_emails: one per email received, accepted or not. An
--     accepted one is a run the agent reports back on when its turn ends
--     (apps/integrations /api/agent/email-runs), and the answer is emailed
--     back. A rejected one (not staff, sender not verified, an auto-reply,
--     rate limited) is kept with its reason for the audit trail, and nothing
--     is sent back. A run the agent never reports on is settled by the hourly
--     cron tick.
--
-- Access is enforced in the app; app access is service-role, so the policies
-- below are the admin-only convention the other pyre_agent_* tables follow.

create table public.pyre_agent_email_threads (
  id uuid primary key default gen_random_uuid(),
  -- The Reply-To token: random, unguessable, unique.
  token text not null check (char_length(token) between 16 and 64),
  -- Login email of the staff member the conversation runs as.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  subject text not null default '' check (char_length(subject) <= 300),
  -- The Pyre Agent conversation (its first session) and the session that
  -- currently carries it.
  conversation_id text check (conversation_id is null or char_length(conversation_id) <= 200),
  session_id text check (session_id is null or char_length(session_id) <= 200),
  -- Message-IDs in the thread, oldest first, for the References header.
  message_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index pyre_agent_email_threads_token_key
  on public.pyre_agent_email_threads (token);

create table public.pyre_agent_inbound_emails (
  id uuid primary key default gen_random_uuid(),
  -- Resend's id for the received email: a redelivered webhook starts nothing.
  resend_email_id text not null check (char_length(resend_email_id) between 1 and 200),
  -- The From address as received, before any check (evidence for rejections).
  from_address text not null default '' check (char_length(from_address) <= 320),
  -- Login email of the staff member it was accepted from; null when rejected
  -- before a person was known.
  asker_email text check (asker_email is null or char_length(asker_email) between 3 and 320),
  subject text not null default '' check (char_length(subject) <= 300),
  message_id text check (message_id is null or char_length(message_id) <= 1000),
  thread_id uuid references public.pyre_agent_email_threads (id) on delete set null,
  -- received → running → answered | failed; or rejected / ignored.
  status text not null default 'received'
    check (status in ('received', 'running', 'answered', 'failed', 'rejected', 'ignored')),
  -- Why it was rejected or ignored (a short code, e.g. not-staff, unverified).
  reason text check (reason is null or char_length(reason) <= 200),
  session_id text check (session_id is null or char_length(session_id) <= 200),
  -- Resend's id for the reply the agent sent back.
  reply_resend_id text check (reply_resend_id is null or char_length(reply_resend_id) <= 200),
  error text check (error is null or char_length(error) <= 1000),
  received_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create unique index pyre_agent_inbound_emails_resend_key
  on public.pyre_agent_inbound_emails (resend_email_id);

-- The per-sender rate limit counts recent emails.
create index pyre_agent_inbound_emails_asker_idx
  on public.pyre_agent_inbound_emails (asker_email, received_at desc);

-- The tick settles what the agent never reported on.
create index pyre_agent_inbound_emails_running_idx
  on public.pyre_agent_inbound_emails (started_at)
  where status = 'running';

alter table public.pyre_agent_email_threads enable row level security;
alter table public.pyre_agent_inbound_emails enable row level security;

create policy "admins can select pyre agent email threads"
  on public.pyre_agent_email_threads for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent email threads"
  on public.pyre_agent_email_threads for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can update pyre agent email threads"
  on public.pyre_agent_email_threads for update
  to authenticated
  using (public.is_admin());

create policy "admins can select pyre agent inbound emails"
  on public.pyre_agent_inbound_emails for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert pyre agent inbound emails"
  on public.pyre_agent_inbound_emails for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can update pyre agent inbound emails"
  on public.pyre_agent_inbound_emails for update
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.pyre_agent_email_threads to service_role;
grant select, insert, update, delete on public.pyre_agent_inbound_emails to service_role;

comment on table public.pyre_agent_email_threads is
  'Each email conversation with Pyre Agent: whose it is, the Reply-To token that finds it, and the Pyre Agent conversation it continues.';
comment on table public.pyre_agent_inbound_emails is
  'Each email received at Pyre Agent''s address: accepted (and how the run went) or rejected/ignored with the reason.';
