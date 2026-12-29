-- The Subscribers table shows when each person was last emailed, and sorts by
-- it: the newest email in the send log that went out, newsletter or not.
-- email_sends_email_idx (email, sent_at) answers it. Otherwise the function is
-- as it was.

drop function public.newsletter_people_table(uuid);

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
  joined_on date,
  -- The last email that went out to them, of any kind.
  last_contacted_at timestamptz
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
    (p.joined_at at time zone 'America/New_York')::date,
    (
      select max(e.sent_at)
      from public.email_sends as e
      where e.email = p.email and e.status = 'sent'
    )
  from public.newsletter_people as p
  left join public.newsletter_subscribers as s on s.id = p.subscriber_id
  where p_segment is null
    or p.email in (select m.email from public.newsletter_segment_members(p_segment) as m);
$$;

revoke execute on function public.newsletter_people_table(uuid) from public, anon, authenticated;
grant execute on function public.newsletter_people_table(uuid) to service_role;
