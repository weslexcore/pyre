-- Tags of our own on the mailing list, added by staff on the Subscribers page.
-- Apart from the ones Momence has (momence_tags), which the daily refresh
-- replaces whole. They stay here: a tag in Momence can set off a discount.

alter table public.newsletter_subscribers
  -- In lower case, as rules hold them.
  add column tags text[] not null default '{}';

-- --- Adding and removing ---
-- For these people, by subscriber id; returns how many of them are on the list.
-- One they already have from Momence is not added again.

create function public.newsletter_tag_people(
  p_ids uuid[],
  p_add text[],
  p_remove text[],
  p_actor text
) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform set_config('pyre.actor', coalesce(p_actor, ''), true);
  update public.newsletter_subscribers as s set
    tags = array(
      select t from unnest(s.tags) as had(t)
      union
      select lower(btrim(a)) from unnest(p_add) as asked(a)
      where btrim(a) <> '' and lower(btrim(a)) <> all (s.momence_tags)
      except
      select lower(btrim(r)) from unnest(p_remove) as gone(r)
      order by 1
    )
  where s.id = any (p_ids);
  get diagnostics v_count = row_count;
  perform set_config('pyre.actor', '', true);
  return v_count;
end;
$$;

-- Every one in use, to choose from.
create function public.newsletter_own_tags()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select distinct t from public.newsletter_subscribers as s, unnest(s.tags) as x(t) order by 1;
$$;

revoke execute on function public.newsletter_tag_people(uuid[], text[], text[], text) from public, anon, authenticated;
revoke execute on function public.newsletter_own_tags() from public, anon, authenticated;
grant execute on function public.newsletter_tag_people(uuid[], text[], text[], text) to service_role;
grant execute on function public.newsletter_own_tags() to service_role;

-- --- Who matches: by either kind of tag ---
-- Otherwise as it was.

create or replace function public.newsletter_subscribers_matching(
  p_rules jsonb,
  p_segment uuid default null
) returns setof public.newsletter_subscribers
language sql
stable
security invoker
set search_path = ''
as $$
  select s.*
  from public.newsletter_subscribers as s
  where (
    p_rules <> '{}'::jsonb
    and (p_rules ->> 'list' is null or p_rules ->> 'list' = any (s.lists))
    and (p_rules -> 'sources' is null or p_rules -> 'sources' ? s.source)
    and (
      p_rules -> 'tags' is null
      or (s.momence_tags || s.tags) && array(select jsonb_array_elements_text(p_rules -> 'tags'))
    )
    and (
      p_rules -> 'withoutTags' is null
      or not (s.momence_tags || s.tags) && array(select jsonb_array_elements_text(p_rules -> 'withoutTags'))
    )
    and (
      p_rules ->> 'joinedWithinDays' is null
      or s.created_at >= now() - make_interval(days => (p_rules ->> 'joinedWithinDays')::integer)
    )
    and (
      p_rules ->> 'joinedBeforeDays' is null
      or s.created_at < now() - make_interval(days => (p_rules ->> 'joinedBeforeDays')::integer)
    )
    and (
      p_rules ->> 'clickedWithinDays' is null
      or exists (
        select 1 from public.email_sends as e
        where e.email = s.email
          and e.clicked_at >= now() - make_interval(days => (p_rules ->> 'clickedWithinDays')::integer)
      )
    )
    and (
      p_rules ->> 'notClickedWithinDays' is null
      or not exists (
        select 1 from public.email_sends as e
        where e.email = s.email
          and e.clicked_at >= now() - make_interval(days => (p_rules ->> 'notClickedWithinDays')::integer)
      )
    )
  )
  or exists (
    select 1 from public.newsletter_segment_people as p
    where p.segment_id = p_segment and p.subscriber_id = s.id
  );
$$;

-- --- The history: also our own tags ---
-- Otherwise as it was. "own" tells them from Momence's.

create or replace function public.newsletter_log_subscriber()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_actor text := nullif(current_setting('pyre.actor', true), '');
  v_changes jsonb := '{}'::jsonb;
  v_added text[];
  v_gone text[];
begin
  if tg_op = 'INSERT' then
    insert into public.newsletter_person_events (email, kind, detail, actor)
    values (new.email, 'joined', jsonb_build_object('source', new.source), v_actor);
    return null;
  end if;

  if tg_op = 'DELETE' then
    insert into public.newsletter_person_events (email, kind, actor)
    values (old.email, 'removed', v_actor);
    return null;
  end if;

  if new.first_name is distinct from old.first_name then
    v_changes := v_changes || jsonb_build_object('first_name',
      jsonb_build_object('from', old.first_name, 'to', new.first_name));
  end if;
  if new.last_name is distinct from old.last_name then
    v_changes := v_changes || jsonb_build_object('last_name',
      jsonb_build_object('from', old.last_name, 'to', new.last_name));
  end if;
  if new.phone is distinct from old.phone then
    v_changes := v_changes || jsonb_build_object('phone',
      jsonb_build_object('from', old.phone, 'to', new.phone));
  end if;
  if v_changes <> '{}'::jsonb then
    insert into public.newsletter_person_events (email, kind, detail, actor)
    values (new.email, 'edited', v_changes, v_actor);
  end if;

  if new.momence_tags is distinct from old.momence_tags then
    v_added := array(select unnest(new.momence_tags) except select unnest(old.momence_tags) order by 1);
    v_gone := array(select unnest(old.momence_tags) except select unnest(new.momence_tags) order by 1);
    if cardinality(v_added) + cardinality(v_gone) > 0 then
      insert into public.newsletter_person_events (email, kind, detail, actor)
      values (new.email, 'tags', jsonb_build_object('added', v_added, 'removed', v_gone), v_actor);
    end if;
  end if;
  if new.tags is distinct from old.tags then
    v_added := array(select unnest(new.tags) except select unnest(old.tags) order by 1);
    v_gone := array(select unnest(old.tags) except select unnest(new.tags) order by 1);
    if cardinality(v_added) + cardinality(v_gone) > 0 then
      insert into public.newsletter_person_events (email, kind, detail, actor)
      values (new.email, 'tags',
        jsonb_build_object('added', v_added, 'removed', v_gone, 'own', true), v_actor);
    end if;
  end if;
  return null;
end;
$$;
