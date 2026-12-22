-- Segments of the mailing list, and the Subscribers view of /admin/emails.
--
--   newsletter_segments        a named part of the list: everyone who matches
--                              its rules, plus anyone added by hand
--   newsletter_segment_people  those added by hand
--   newsletter_people          (view) everyone on the list or on the
--                              suppression list, with where they stand
--
-- Membership is worked out when it is asked for, never stored, so a segment
-- is up to date when an issue goes out.
--
-- An issue sent to a segment has list 'segment' and a segment_id. The list
-- value is deliberate: nobody's lists include 'segment', so code that doesn't
-- know about segments (an older deployment on this database) finds no one to
-- send to, where a bare segment_id would have it mail the whole list.
--
-- Consent is unchanged: email_suppressions is still checked by the send, for
-- a segment as for a list.

-- --- Segments ---

create table public.newsletter_segments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0 and char_length(name) <= 60),
  -- lib/email/newsletter/segment-rules.ts. All of them must hold; {} matches
  -- nobody, leaving only the people added by hand.
  rules jsonb not null default '{}'::jsonb check (jsonb_typeof(rules) = 'object'),
  created_by text,
  -- Removed from the page. The row stays: sent issues name the segment they went to.
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index newsletter_segments_name_idx
  on public.newsletter_segments (lower(name))
  where archived_at is null;

create trigger newsletter_segments_set_updated_at
  before update on public.newsletter_segments
  for each row execute function public.set_updated_at();

create table public.newsletter_segment_people (
  segment_id uuid not null references public.newsletter_segments (id) on delete cascade,
  subscriber_id uuid not null references public.newsletter_subscribers (id) on delete cascade,
  added_by text,
  created_at timestamptz not null default now(),
  primary key (segment_id, subscriber_id)
);

create index newsletter_segment_people_subscriber_idx
  on public.newsletter_segment_people (subscriber_id);

alter table public.newsletter_segments enable row level security;
alter table public.newsletter_segment_people enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select newsletter segments"
  on public.newsletter_segments for select
  to authenticated
  using (public.is_admin());

create policy "admins can select newsletter segment people"
  on public.newsletter_segment_people for select
  to authenticated
  using (public.is_admin());

grant all on table public.newsletter_segments to service_role;
grant all on table public.newsletter_segment_people to service_role;

-- "Has this person clicked lately", for the click rules.
create index email_sends_clicked_idx
  on public.email_sends (email, clicked_at)
  where clicked_at is not null;

-- --- Issues ---

alter table public.newsletters
  drop constraint newsletters_list_check;

alter table public.newsletters
  add column segment_id uuid references public.newsletter_segments (id) on delete restrict,
  add constraint newsletters_list_check check (list in ('newsletter', 'volunteer', 'segment')),
  add constraint newsletters_segment_check check ((list = 'segment') = (segment_id is not null));

comment on column public.newsletters.segment_id is
  'The segment this issue goes to, when list is ''segment''; null otherwise.';

create index newsletters_segment_idx on public.newsletters (segment_id);

-- --- Who matches ---

-- Subscribers matching a set of rules, plus those added by hand to p_segment
-- (null for a segment not saved yet).
create function public.newsletter_subscribers_matching(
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

-- The same for a saved segment: what the send walks.
create function public.newsletter_segment_members(p_segment uuid)
returns setof public.newsletter_subscribers
language sql
stable
security invoker
set search_path = ''
as $$
  select m.*
  from public.newsletter_segments as g
  cross join lateral public.newsletter_subscribers_matching(g.rules, g.id) as m
  where g.id = p_segment;
$$;

-- How many people that is, and how many of them can be emailed.
create function public.newsletter_audience_size(p_rules jsonb, p_segment uuid default null)
returns table (subscribers bigint, reachable bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select count(*), count(*) filter (where x.email is null)
  from public.newsletter_subscribers_matching(p_rules, p_segment) as m
  left join public.email_suppressions as x on x.email = m.email;
$$;

-- Every segment on the page, with its size.
create function public.newsletter_segment_list()
returns table (
  id uuid,
  name text,
  rules jsonb,
  added_by_hand bigint,
  subscribers bigint,
  reachable bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    g.id,
    g.name,
    g.rules,
    (select count(*) from public.newsletter_segment_people as p where p.segment_id = g.id),
    a.subscribers,
    a.reachable
  from public.newsletter_segments as g
  cross join lateral public.newsletter_audience_size(g.rules, g.id) as a
  where g.archived_at is null
  order by lower(g.name);
$$;

-- --- Everyone, and where they stand ---

-- Someone can be on the suppression list and never have joined the mailing
-- list (a Momence opt-out, a bounced booking email), so both sides are kept.
create view public.newsletter_people
with (security_invoker = true)
as
  select
    coalesce(s.email, x.email) as email,
    s.id as subscriber_id,
    s.first_name,
    s.last_name,
    coalesce(s.lists, '{}'::text[]) as lists,
    s.source,
    s.created_at as joined_at,
    case
      when x.email is null then 'subscribed'
      when x.reason = 'bounce' then 'bounced'
      when x.reason = 'complaint' then 'complained'
      else 'unsubscribed'
    end as status,
    x.reason as left_reason,
    x.source as left_via,
    x.created_at as left_at,
    coalesce(x.created_at, s.created_at) as changed_at,
    lower(concat_ws(' ', coalesce(s.email, x.email), s.first_name, s.last_name)) as search
  from public.newsletter_subscribers as s
  full join public.email_suppressions as x on x.email = s.email;

create function public.newsletter_people_in_segment(p_segment uuid)
returns setof public.newsletter_people
language sql
stable
security invoker
set search_path = ''
as $$
  select p.*
  from public.newsletter_people as p
  where p.email in (select m.email from public.newsletter_segment_members(p_segment) as m);
$$;

-- Head counts by status and by where people joined.
create function public.newsletter_people_summary()
returns table (status text, source text, people bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.status, p.source, count(*)
  from public.newsletter_people as p
  group by p.status, p.source;
$$;

-- --- Access: the app's service role only ---

revoke all on table public.newsletter_people from public, anon, authenticated;
grant select on table public.newsletter_people to service_role;

revoke execute on function public.newsletter_subscribers_matching(jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.newsletter_segment_members(uuid) from public, anon, authenticated;
revoke execute on function public.newsletter_audience_size(jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.newsletter_segment_list() from public, anon, authenticated;
revoke execute on function public.newsletter_people_in_segment(uuid) from public, anon, authenticated;
revoke execute on function public.newsletter_people_summary() from public, anon, authenticated;

grant execute on function public.newsletter_subscribers_matching(jsonb, uuid) to service_role;
grant execute on function public.newsletter_segment_members(uuid) to service_role;
grant execute on function public.newsletter_audience_size(jsonb, uuid) to service_role;
grant execute on function public.newsletter_segment_list() to service_role;
grant execute on function public.newsletter_people_in_segment(uuid) to service_role;
grant execute on function public.newsletter_people_summary() to service_role;
