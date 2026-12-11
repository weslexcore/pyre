-- Journeys that start when someone joins the mailing list.
--
-- A website sign-up (the footer form, the promo popup, the volunteer page,
-- partner and link-in-bio pages) is only an email address, and usually not a
-- Momence customer. Until now every journey enrollment was keyed on a Momence
-- member id. This migration lets an enrollment be keyed on its email instead,
-- and lets the sign-up say whether the address was new to the list, so the
-- app can start a journey only for a first sign-up.
--
--   * newsletter_subscribe now returns the lists this call added: every list
--     for a new address, {} for a repeat sign-up, {volunteer} for a newsletter
--     subscriber who joins the volunteer list. Otherwise it behaves as before
--     (lists are only added, a name is only written when one is given, the
--     first source is kept). A new return type means drop and create.
--
--   * journey_enrollments.member_id may be null: the person was not a Momence
--     customer when they enrolled. Their row is keyed on email (lowercase, as
--     before), with the same two rules as member rows: one row per run
--     (journey, email, cycle) and at most one active run per journey. The
--     member rules are untouched; their unique constraint already treats null
--     member ids as distinct.
--
--   * journey_step_events.member_id may be null, for the step log of those
--     enrollments and for sign-ups a journey turned away.

-- --- newsletter_subscribe ---

drop function public.newsletter_subscribe(text, text[], text, text, text);

create function public.newsletter_subscribe(
  p_email text,
  p_lists text[],
  p_source text,
  p_first_name text default null,
  p_last_name text default null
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
  insert into public.newsletter_subscribers as s (email, lists, source, first_name, last_name)
  values (
    v_email,
    p_lists,
    p_source,
    nullif(btrim(p_first_name), ''),
    nullif(btrim(p_last_name), '')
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
    last_name = coalesce(nullif(btrim(p_last_name), ''), s.last_name)
  where s.email = v_email;

  return array(
    select l
    from (select unnest(p_lists) except select unnest(coalesce(v_before, '{}'::text[]))) as t(l)
    order by 1
  );
end;
$$;

revoke execute on function public.newsletter_subscribe(text, text[], text, text, text)
  from public, anon, authenticated;
grant execute on function public.newsletter_subscribe(text, text[], text, text, text)
  to service_role;

-- --- journey_enrollments ---

alter table public.journey_enrollments
  alter column member_id drop not null;

-- One row per run for an email-keyed enrollment, like (journey_id, member_id,
-- cycle) for member rows.
create unique index journey_enrollments_journey_email_cycle_idx
  on public.journey_enrollments (journey_id, email, cycle)
  where member_id is null;

-- And at most one active run per journey, like journey_enrollments_one_active_idx.
create unique index journey_enrollments_one_active_email_idx
  on public.journey_enrollments (journey_id, email)
  where member_id is null and status = 'active';

-- --- journey_step_events ---

alter table public.journey_step_events
  alter column member_id drop not null;
