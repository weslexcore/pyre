-- Who came to which events, so a segment of the mailing list can be everyone who
-- has been to an event with a tag ("sound bath"), or everyone who hasn't.
--
-- Momence can't be asked that when an issue goes out: its bookings are read one
-- session at a time, and its events feed, which has the tags, lists only what is
-- still to come. So the hourly event-attendance job (lib/mailing-list/
-- event-attendance) keeps the tags of each event while it is in the feed, and
-- after it is over the addresses of the people who were checked in.
--
--   momence_events     an event's tags, and whether its check-ins were read
--   event_attendance   who was checked in to it
--
-- Attendance goes by address, not by subscriber: someone can come before they are
-- on the list, and is matched once they join.

create table public.momence_events (
  -- Momence's id of the session.
  session_id bigint primary key,
  -- In lower case, as rules hold them.
  tags text[] not null default '{}',
  ends_at timestamptz not null,
  -- When its check-ins were last read; null when they haven't been.
  attendance_read_at timestamptz,
  -- Read a day or more after the end: nobody is checked in later than that.
  settled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.momence_events is
  'The tags of each Momence event, kept from the events feed while it is upcoming, and whether its check-ins have been read into event_attendance.';

create index momence_events_unsettled_idx
  on public.momence_events (ends_at)
  where not settled;

create trigger momence_events_set_updated_at
  before update on public.momence_events
  for each row execute function public.set_updated_at();

create table public.event_attendance (
  -- In lower case, as on the mailing list. First: segments look people up by it.
  email text not null check (email = lower(btrim(email)) and email <> ''),
  session_id bigint not null references public.momence_events (session_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (email, session_id)
);

comment on table public.event_attendance is
  'Who was checked in to each tagged Momence event, by email address. Read by newsletter_subscribers_matching for the attendedTags and notAttendedTags rules.';

create index event_attendance_session_idx on public.event_attendance (session_id);

alter table public.momence_events enable row level security;
alter table public.event_attendance enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select momence events"
  on public.momence_events for select
  to authenticated
  using (public.is_admin());

create policy "admins can select event attendance"
  on public.event_attendance for select
  to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.momence_events to service_role;
grant select, insert, update, delete on public.event_attendance to service_role;

-- --- Saving one event's check-ins ---
-- p_emails is everyone checked in: they replace whoever was there before, so a
-- check-in that was undone goes.

create function public.set_event_attendance(
  p_session bigint,
  p_emails text[],
  p_settled boolean
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  delete from public.event_attendance as a
  where a.session_id = p_session and a.email <> all (p_emails);
  insert into public.event_attendance (email, session_id)
  select distinct e, p_session from unnest(p_emails) as x(e)
  on conflict do nothing;
  update public.momence_events as v
  set attendance_read_at = now(), settled = p_settled
  where v.session_id = p_session;
end;
$$;

-- Every tag an event has had, to choose from.
create function public.event_tags()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select distinct t from public.momence_events as v, unnest(v.tags) as x(t) order by 1;
$$;

revoke execute on function public.set_event_attendance(bigint, text[], boolean) from public, anon, authenticated;
revoke execute on function public.event_tags() from public, anon, authenticated;
grant execute on function public.set_event_attendance(bigint, text[], boolean) to service_role;
grant execute on function public.event_tags() to service_role;

-- --- Who matches: also by the events they came to ---
-- Otherwise as it was. "attendedTags" is an event with any of them,
-- "notAttendedTags" no event with any of them.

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
      p_rules -> 'attendedTags' is null
      or exists (
        select 1
        from public.event_attendance as a
        join public.momence_events as v on v.session_id = a.session_id
        where a.email = s.email
          and v.tags && array(select jsonb_array_elements_text(p_rules -> 'attendedTags'))
      )
    )
    and (
      p_rules -> 'notAttendedTags' is null
      or not exists (
        select 1
        from public.event_attendance as a
        join public.momence_events as v on v.session_id = a.session_id
        where a.email = s.email
          and v.tags && array(select jsonb_array_elements_text(p_rules -> 'notAttendedTags'))
      )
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
