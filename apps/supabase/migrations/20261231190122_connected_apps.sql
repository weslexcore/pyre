-- Connected apps: staff using their own AI app (Claude, ChatGPT, Cursor, …)
-- with Pyre's tools, as themselves, instead of the Pyre Agent chat.
--
-- The integrations app is a small OAuth 2.1 server for its own MCP endpoint
-- (/mcp; code in apps/integrations src/lib/connected-apps). Supabase Auth has
-- an OAuth server too, and it is deliberately not used: a token it issues is
-- a full session for the person. It reads and writes the Data API under their
-- RLS grants, and it can change their password through the Auth API. The
-- tokens here are opaque and mean something only to /mcp, so a connected app
-- can do what the tools do and nothing else.
--
--   1. connected_app_clients: an app that registered itself (RFC 7591), which
--      is how MCP clients introduce themselves. Registering gives nothing.
--   2. connected_app_codes: a person said yes on /admin/ask/connect; the app
--      swaps the code, once, for tokens.
--   3. connected_apps: one person's connection to one app. Disconnecting sets
--      revoked_at; the row stays, because the log points at it.
--   4. connected_app_tokens: SHA-256 hashes of the connection's tokens.
--   5. connected_app_calls: the record of every tool an app called as a
--      person. Written before the tool runs, and the tool does not run if it
--      cannot be written.
--   6. pyre_agent_actions.connected_app_id: which app proposed a change, null
--      for Pyre Agent's own chat. A connected app only ever proposes: the
--      person applies it in the dashboard (/admin/ask/changes/<id>).
--
-- App access is service-role. No table here has a policy for signed-in people
-- except the two that hold no secrets and record what was done.

create table public.connected_app_clients (
  -- The OAuth client_id.
  id uuid primary key default gen_random_uuid(),
  -- What the app calls itself. Unverified: the consent page says so.
  name text not null check (char_length(name) between 1 and 100),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  -- When somebody last connected it; one nobody ever has is cleared out.
  connected_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.connected_apps (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.connected_app_clients (id),
  name text not null check (char_length(name) between 1 and 100),
  -- Login email of the person it acts as (named owner_email so
  -- staff_email_carry_records moves it with an email change).
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  last_used_at timestamptz,
  revoked_at timestamptz,
  -- Who disconnected it: the person, or an admin. Null when Pyre did, because
  -- a used token was presented again.
  revoked_by text,
  created_at timestamptz not null default now()
);

create index connected_apps_owner_idx on public.connected_apps (owner_email, created_at desc);

create table public.connected_app_codes (
  code_hash text primary key,
  client_id uuid not null references public.connected_app_clients (id) on delete cascade,
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  redirect_uri text not null,
  -- PKCE, S256 only.
  code_challenge text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  -- The connection it became, so using a code twice can end that connection.
  connected_app_id uuid references public.connected_apps (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.connected_app_tokens (
  token_hash text primary key,
  connected_app_id uuid not null references public.connected_apps (id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz not null,
  -- A refresh token is good once.
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index connected_app_tokens_app_idx on public.connected_app_tokens (connected_app_id);
create index connected_app_tokens_expires_idx on public.connected_app_tokens (expires_at);

create table public.connected_app_calls (
  id uuid primary key default gen_random_uuid(),
  connected_app_id uuid not null references public.connected_apps (id),
  -- Who it was done as.
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  tool text not null check (char_length(tool) between 1 and 100),
  -- Exactly what the app asked for.
  input jsonb not null default '{}'::jsonb check (jsonb_typeof(input) = 'object'),
  -- started: running, or the server died before it could say how it went.
  outcome text not null default 'started' check (outcome in ('started', 'ok', 'failed')),
  error text check (error is null or char_length(error) <= 1000),
  -- The change it proposed, if it did.
  action_id uuid references public.pyre_agent_actions (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index connected_app_calls_owner_idx
  on public.connected_app_calls (owner_email, created_at desc);
create index connected_app_calls_created_idx on public.connected_app_calls (created_at desc);

alter table public.pyre_agent_actions
  add column connected_app_id uuid references public.connected_apps (id);

create index pyre_agent_actions_connected_app_idx
  on public.pyre_agent_actions (asked_by, created_at desc)
  where connected_app_id is not null;

alter table public.connected_app_clients enable row level security;
alter table public.connected_apps enable row level security;
alter table public.connected_app_codes enable row level security;
alter table public.connected_app_tokens enable row level security;
alter table public.connected_app_calls enable row level security;

create policy "admins can select connected apps"
  on public.connected_apps for select
  to authenticated
  using (public.is_admin());

create policy "admins can select connected app calls"
  on public.connected_app_calls for select
  to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.connected_app_clients to service_role;
grant select, insert, update, delete on public.connected_app_codes to service_role;
grant select, insert, update, delete on public.connected_app_tokens to service_role;
grant select, insert, update on public.connected_apps to service_role;
grant select, insert, update on public.connected_app_calls to service_role;

-- The record of what was done is kept. A trigger rather than only leaving out
-- the grant, because Supabase's default privileges grant delete anyway.
create function public.connected_apps_keep_record()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is a record of what was done and cannot be deleted from', tg_table_name;
end;
$$;

create trigger connected_apps_keep_record
  before delete or truncate on public.connected_apps
  for each statement execute function public.connected_apps_keep_record();

create trigger connected_app_calls_keep_record
  before delete or truncate on public.connected_app_calls
  for each statement execute function public.connected_apps_keep_record();

comment on table public.connected_app_clients is
  'AI apps that registered themselves with the MCP endpoint (OAuth dynamic client registration). Gives no access by itself.';
comment on table public.connected_apps is
  'One person''s connection to an AI app of their own, which may call Pyre''s tools as them. Managed on /admin/ask/apps; disconnected rows are kept for the log.';
comment on table public.connected_app_codes is
  'One-time OAuth codes from /admin/ask/connect, hashed.';
comment on table public.connected_app_tokens is
  'SHA-256 hashes of connected apps'' access and refresh tokens. They work only on /mcp.';
comment on table public.connected_app_calls is
  'Every tool a connected app called as a person: what, with which input, and how it went. Written before the tool runs.';
comment on column public.pyre_agent_actions.connected_app_id is
  'The connected app that proposed this change; null when Pyre Agent did, in its own chat.';
