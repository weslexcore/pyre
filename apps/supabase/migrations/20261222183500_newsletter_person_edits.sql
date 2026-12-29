-- Names and phone numbers on the mailing list can be edited by an admin, from
-- someone's profile on the Subscribers page. Momence is still where they come
-- from, so a field someone edited is marked, and what arrives from Momence
-- leaves it alone. Emptying a field takes the mark off: Momence fills it again.

alter table public.newsletter_subscribers
  add column edited_fields text[] not null default '{}'
    check (edited_fields <@ array['first_name', 'last_name', 'phone']::text[]);

-- --- The edit ---
-- Takes the fields that changed, { first_name, last_name, phone }, and returns
-- whether that address is on the list. A blank one is emptied.

create function public.newsletter_edit_person(p_email text, p_changes jsonb)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.newsletter_subscribers as s set
    first_name = case when p_changes ? 'first_name'
      then nullif(btrim(p_changes ->> 'first_name'), '') else s.first_name end,
    last_name = case when p_changes ? 'last_name'
      then nullif(btrim(p_changes ->> 'last_name'), '') else s.last_name end,
    phone = case when p_changes ? 'phone'
      then nullif(btrim(p_changes ->> 'phone'), '') else s.phone end,
    edited_fields = array(
      select f from unnest(s.edited_fields) as kept(f) where not p_changes ? f
      union
      select c.key from jsonb_each_text(p_changes) as c where btrim(c.value) <> ''
      order by 1
    )
  where s.email = lower(btrim(p_email));
  return found;
end;
$$;

revoke execute on function public.newsletter_edit_person(text, jsonb) from public, anon, authenticated;
grant execute on function public.newsletter_edit_person(text, jsonb) to service_role;

-- --- newsletter_subscribe: keeps what was edited ---
-- Otherwise as it was.

create or replace function public.newsletter_subscribe(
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
    first_name = case when 'first_name' = any(s.edited_fields) then s.first_name
      else coalesce(nullif(btrim(p_first_name), ''), s.first_name) end,
    last_name = case when 'last_name' = any(s.edited_fields) then s.last_name
      else coalesce(nullif(btrim(p_last_name), ''), s.last_name) end,
    phone = case when 'phone' = any(s.edited_fields) then s.phone
      else coalesce(nullif(btrim(p_phone), ''), s.phone) end
  where s.email = v_email;

  return array(
    select l
    from (select unnest(p_lists) except select unnest(coalesce(v_before, '{}'::text[]))) as t(l)
    order by 1
  );
end;
$$;

-- --- The refresh from Momence: keeps an edited phone number ---
-- Otherwise as it was.

create or replace function public.newsletter_set_from_momence(p_people jsonb)
returns integer
language sql
security invoker
set search_path = ''
as $$
  with incoming as (
    select
      p.key as email,
      nullif(btrim(p.value ->> 'phone'), '') as phone,
      case
        when jsonb_typeof(p.value -> 'tags') = 'array' then array(
          select distinct lower(btrim(t))
          from jsonb_array_elements_text(p.value -> 'tags') as x(t)
          where btrim(t) <> ''
          order by 1
        )
      end as tags
    from jsonb_each(p_people) as p
  ),
  merged as (
    select
      s.id,
      case when 'phone' = any(s.edited_fields) then s.phone
        else coalesce(i.phone, s.phone) end as phone,
      coalesce(i.tags, s.momence_tags) as tags
    from public.newsletter_subscribers as s
    join incoming as i on i.email = s.email
  ),
  changed as (
    update public.newsletter_subscribers as s
    set phone = m.phone, momence_tags = m.tags
    from merged as m
    where s.id = m.id
      and (m.phone is distinct from s.phone or m.tags is distinct from s.momence_tags)
    returning 1
  )
  select count(*)::integer from changed;
$$;
