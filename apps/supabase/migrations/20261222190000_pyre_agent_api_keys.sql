-- Pyre Agent: API keys admins add from its settings page
-- (/admin/ask/settings, /api/admin/agent-api-keys) instead of from an
-- environment variable and a redeploy. Stripe's reporting key is the first;
-- which keys exist is defined in code (apps/integrations
-- src/lib/pyre-agent/api-keys.ts), so adding one needs no migration.
--
-- 1. pyre_agent_api_keys: one row per key that is set, saying who set it and
--    when, and how it ends (enough to recognize it, not to use it). The key
--    itself is in Supabase Vault, encrypted at rest and in backups; the row
--    holds only the id of that secret.
--
-- 2. Three functions, for the service role alone, that are the only way the
--    app touches the secret: save (insert or replace), read, delete. Each
--    keeps the row and its secret together in one transaction. PostgREST
--    does not expose the vault schema, so without them nothing outside the
--    database could reach it.
--
-- The app never sends a saved key to a browser, not even to the admin who
-- set it. Deleting a key puts its environment variable back in use, if set.

create extension if not exists supabase_vault with schema vault;

create table public.pyre_agent_api_keys (
  name text primary key check (name ~ '^[a-z][a-z0-9_]{0,59}$'),
  -- vault.secrets.id. No foreign key: vault belongs to the extension.
  secret_id uuid not null unique,
  -- What the settings page shows, e.g. rk_live_…x7Qa.
  hint text not null check (char_length(hint) between 1 and 40),
  -- Login email of the admin who last set it (staff_email_carry_records
  -- moves it with an email change).
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger pyre_agent_api_keys_set_updated_at
  before update on public.pyre_agent_api_keys
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_api_keys enable row level security;

-- App access is service-role. Reading which keys are set is harmless to an
-- admin; there is no policy to write, because a row written on its own would
-- not match its secret.
create policy "admins can select pyre agent api keys"
  on public.pyre_agent_api_keys for select
  to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.pyre_agent_api_keys to service_role;

comment on table public.pyre_agent_api_keys is
  'API keys admins set on /admin/ask/settings: who, when, and a hint. The key itself is in Supabase Vault (secret_id), reached only through save_, read_ and delete_pyre_agent_api_key.';

create function public.save_pyre_agent_api_key(
  p_name text,
  p_value text,
  p_hint text,
  p_updated_by text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret_id uuid;
begin
  if char_length(coalesce(p_value, '')) not between 8 and 1000 then
    raise exception 'The key is empty, too short or too long';
  end if;

  -- One save of a key at a time: two first saves at once would otherwise
  -- both try to create its secret.
  perform pg_advisory_xact_lock(hashtext('pyre_agent_api_key:' || p_name));

  select secret_id into v_secret_id
    from public.pyre_agent_api_keys
    where name = p_name;

  if v_secret_id is null then
    v_secret_id := vault.create_secret(
      p_value,
      'pyre_agent_api_key:' || p_name,
      'Set on /admin/ask/settings. Change it there.'
    );
    insert into public.pyre_agent_api_keys (name, secret_id, hint, updated_by)
      values (p_name, v_secret_id, p_hint, p_updated_by);
  else
    perform vault.update_secret(v_secret_id, p_value);
    update public.pyre_agent_api_keys
      set hint = p_hint, updated_by = p_updated_by
      where name = p_name;
  end if;
end;
$$;

-- Null when the key is not set.
create function public.read_pyre_agent_api_key(p_name text) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.decrypted_secret
  from public.pyre_agent_api_keys k
  join vault.decrypted_secrets s on s.id = k.secret_id
  where k.name = p_name;
$$;

create function public.delete_pyre_agent_api_key(p_name text) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret_id uuid;
begin
  delete from public.pyre_agent_api_keys
    where name = p_name
    returning secret_id into v_secret_id;
  delete from vault.secrets where id = v_secret_id;
end;
$$;

-- Functions are executable by everyone unless told otherwise, and Supabase
-- grants new ones to anon and authenticated by name.
revoke all on function public.save_pyre_agent_api_key(text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.read_pyre_agent_api_key(text)
  from public, anon, authenticated;
revoke all on function public.delete_pyre_agent_api_key(text)
  from public, anon, authenticated;
grant execute on function public.save_pyre_agent_api_key(text, text, text, text) to service_role;
grant execute on function public.read_pyre_agent_api_key(text) to service_role;
grant execute on function public.delete_pyre_agent_api_key(text) to service_role;
