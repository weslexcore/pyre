-- Momence tags on the mailing list, so a segment can be everyone with a tag, or
-- everyone without one. Like phone numbers they are Momence's: they come with
-- each customer it adds to the list, and once a day for everyone on it
-- (lib/mailing-list/from-momence). Unlike a phone number, the tags are replaced
-- whole, so one taken off in Momence comes off here.

alter table public.newsletter_subscribers
  -- Tag names in lower case, as rules hold them.
  add column momence_tags text[] not null default '{}';

-- --- The refresh: phone numbers and tags ---
-- Takes { email: { phone, tags } } and returns how many people changed. People
-- who aren't on the list are ignored, not added. A missing phone leaves the one
-- there is; so do missing tags.

drop function public.newsletter_set_phones(jsonb);

create function public.newsletter_set_from_momence(p_people jsonb)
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
  changed as (
    update public.newsletter_subscribers as s
    set
      phone = coalesce(i.phone, s.phone),
      momence_tags = coalesce(i.tags, s.momence_tags)
    from incoming as i
    where s.email = i.email
      and (
        coalesce(i.phone, s.phone) is distinct from s.phone
        or coalesce(i.tags, s.momence_tags) is distinct from s.momence_tags
      )
    returning 1
  )
  select count(*)::integer from changed;
$$;

revoke execute on function public.newsletter_set_from_momence(jsonb) from public, anon, authenticated;
grant execute on function public.newsletter_set_from_momence(jsonb) to service_role;

-- --- Who matches: also by tag ---
-- Otherwise as it was. "tags" is any of them, "withoutTags" none of them.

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
      or s.momence_tags && array(select jsonb_array_elements_text(p_rules -> 'tags'))
    )
    and (
      p_rules -> 'withoutTags' is null
      or not s.momence_tags && array(select jsonb_array_elements_text(p_rules -> 'withoutTags'))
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
