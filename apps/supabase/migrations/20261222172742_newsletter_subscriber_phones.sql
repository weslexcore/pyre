-- Phone numbers are kept on the mailing list, instead of being read from
-- Momence each time the Subscribers table is opened. They come from Momence:
-- with each customer it adds to the list, and once a day for everyone on it
-- (lib/mailing-list/phones). As with names, a number is only ever replaced by
-- another, never blanked.

alter table public.newsletter_subscribers
  -- +<country><digits> where it could be read as a number, else as Momence has it.
  add column phone text check (btrim(phone) <> '');

-- --- newsletter_subscribe: takes a phone number ---
-- Otherwise as it was. The new argument has a default, so an older deployment
-- on this database can still call it.

drop function public.newsletter_subscribe(text, text[], text, text, text);

create function public.newsletter_subscribe(
  p_email text,
  p_lists text[],
  p_source text,
  p_first_name text default null,
  p_last_name text default null,
  p_phone text default null
) returns text[]
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
  v_inserted text[];
  v_before text[];
begin
  -- A new address: every list it asked for is new. A concurrent sign-up for
  -- the same address waits on the insert, then takes the update path below.
  insert into public.newsletter_subscribers as s
    (email, lists, source, first_name, last_name, phone)
  values (
    v_email,
    p_lists,
    p_source,
    nullif(btrim(p_first_name), ''),
    nullif(btrim(p_last_name), ''),
    nullif(btrim(p_phone), '')
  )
  on conflict (email) do nothing
  returning s.lists into v_inserted;

  if found then
    return array(select distinct l from unnest(v_inserted) as t(l) order by 1);
  end if;

  -- Already subscribed: lock the row so the lists read here are the ones the
  -- update extends.
  select s.lists into v_before
  from public.newsletter_subscribers as s
  where s.email = v_email
  for update;

  update public.newsletter_subscribers as s set
    lists = array(select distinct l from unnest(s.lists || p_lists) as t(l) order by 1),
    first_name = coalesce(nullif(btrim(p_first_name), ''), s.first_name),
    last_name = coalesce(nullif(btrim(p_last_name), ''), s.last_name),
    phone = coalesce(nullif(btrim(p_phone), ''), s.phone)
  where s.email = v_email;

  return array(
    select l
    from (select unnest(p_lists) except select unnest(coalesce(v_before, '{}'::text[]))) as t(l)
    order by 1
  );
end;
$$;

revoke execute on function public.newsletter_subscribe(text, text[], text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.newsletter_subscribe(text, text[], text, text, text, text)
  to service_role;

-- --- The daily refresh ---
-- Takes { email: phone } and returns how many changed. People who aren't on
-- the list are ignored, not added.

create function public.newsletter_set_phones(p_phones jsonb)
returns integer
language sql
security invoker
set search_path = ''
as $$
  with changed as (
    update public.newsletter_subscribers as s
    set phone = p.value
    from jsonb_each_text(p_phones) as p
    where s.email = p.key
      and btrim(p.value) <> ''
      and s.phone is distinct from p.value
    returning 1
  )
  select count(*)::integer from changed;
$$;

revoke execute on function public.newsletter_set_phones(jsonb) from public, anon, authenticated;
grant execute on function public.newsletter_set_phones(jsonb) to service_role;

-- --- The Subscribers table reads the stored number ---

drop function public.newsletter_people_table(uuid, jsonb);

create function public.newsletter_people_table(
  p_segment uuid default null
) returns table (
  email text,
  subscriber_id uuid,
  first_name text,
  last_name text,
  phone text,
  source text,
  joined_at timestamptz,
  status text,
  left_reason text,
  left_via text,
  left_at timestamptz,
  -- What the names and the phone sort and match by; null when blank, so that
  -- people without one come last either way.
  first_key text,
  last_key text,
  phone_key text,
  -- The day at the sauna.
  joined_on date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    p.email,
    p.subscriber_id,
    p.first_name,
    p.last_name,
    s.phone,
    p.source,
    p.joined_at,
    p.status,
    p.left_reason,
    p.left_via,
    p.left_at,
    nullif(lower(btrim(p.first_name)), ''),
    nullif(lower(btrim(p.last_name)), ''),
    nullif(regexp_replace(s.phone, '\D', '', 'g'), ''),
    (p.joined_at at time zone 'America/New_York')::date
  from public.newsletter_people as p
  left join public.newsletter_subscribers as s on s.id = p.subscriber_id
  where p_segment is null
    or p.email in (select m.email from public.newsletter_segment_members(p_segment) as m);
$$;

revoke execute on function public.newsletter_people_table(uuid) from public, anon, authenticated;
grant execute on function public.newsletter_people_table(uuid) to service_role;
