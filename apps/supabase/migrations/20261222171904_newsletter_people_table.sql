-- The Subscribers view as a table: a column each for first name, last name,
-- email, phone, the day they joined and the source, all sorted and filtered here.
--
-- Phone numbers are Momence's and are not stored. The app passes in the ones it
-- has read from Momence ({ email: phone }), and they are joined on for the one
-- query, so the column sorts and filters like the rest.

create function public.newsletter_people_table(
  p_segment uuid default null,
  p_phones jsonb default '{}'::jsonb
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
    phones.value,
    p.source,
    p.joined_at,
    p.status,
    p.left_reason,
    p.left_via,
    p.left_at,
    nullif(lower(btrim(p.first_name)), ''),
    nullif(lower(btrim(p.last_name)), ''),
    nullif(regexp_replace(phones.value, '\D', '', 'g'), ''),
    (p.joined_at at time zone 'America/New_York')::date
  from public.newsletter_people as p
  left join jsonb_each_text(p_phones) as phones on phones.key = p.email
  where p_segment is null
    or p.email in (select m.email from public.newsletter_segment_members(p_segment) as m);
$$;

revoke execute on function public.newsletter_people_table(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.newsletter_people_table(uuid, jsonb) to service_role;

-- What it replaces.
drop function public.newsletter_people_in_segment(uuid);
