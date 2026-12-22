-- The history of each person on the mailing list: when they joined, opted out and
-- had their details or tags changed. The Subscribers page shows it in their
-- profile.
--
-- Events are written by triggers, so it doesn't matter who made the change: the
-- page, a sign-up form, a webhook or the refresh from Momence. A change made by
-- someone on staff names them, through the pyre.actor setting.

create table public.newsletter_person_events (
  id bigint generated always as identity primary key,
  email text not null check (email = lower(email)),
  at timestamptz not null default now(),
  -- lib/email/newsletter/person-events.ts puts each into words.
  kind text not null check (kind in (
    'joined', 'removed', 'edited', 'tags', 'opted_out', 'opted_in'
  )),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  -- The staff member who did it; null when it wasn't one.
  actor text
);

create index newsletter_person_events_email_idx
  on public.newsletter_person_events (email, at desc, id desc);

alter table public.newsletter_person_events enable row level security;

-- The app's service role only.
revoke all on table public.newsletter_person_events from public, anon, authenticated;
grant all on table public.newsletter_person_events to service_role;

-- --- What is known of the past ---

insert into public.newsletter_person_events (email, at, kind, detail)
select s.email, s.created_at, 'joined', jsonb_build_object('source', s.source)
from public.newsletter_subscribers as s;

insert into public.newsletter_person_events (email, at, kind, detail)
select x.email, x.created_at, 'opted_out', jsonb_build_object('reason', x.reason, 'via', x.source)
from public.email_suppressions as x;

-- --- The list ---

create function public.newsletter_log_subscriber()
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
  return null;
end;
$$;

create trigger newsletter_subscribers_log
  after insert or update or delete on public.newsletter_subscribers
  for each row execute function public.newsletter_log_subscriber();

-- --- Opting out ---

create function public.newsletter_log_suppression()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.newsletter_person_events (email, kind, detail)
    values (new.email, 'opted_out', jsonb_build_object('reason', new.reason, 'via', new.source));
  else
    insert into public.newsletter_person_events (email, kind, actor)
    values (old.email, 'opted_in', nullif(current_setting('pyre.actor', true), ''));
  end if;
  return null;
end;
$$;

create trigger email_suppressions_log
  after insert or delete on public.email_suppressions
  for each row execute function public.newsletter_log_suppression();

-- --- Changes made by staff say who made them ---

-- Otherwise as it was. The new argument has a default, so an older deployment
-- on this database can still call it.
drop function public.newsletter_edit_person(text, jsonb);

create function public.newsletter_edit_person(
  p_email text,
  p_changes jsonb,
  p_actor text default null
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_found boolean;
begin
  perform set_config('pyre.actor', coalesce(p_actor, ''), true);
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
  v_found := found;
  perform set_config('pyre.actor', '', true);
  return v_found;
end;
$$;

-- --- Access: the app's service role only ---

revoke execute on function public.newsletter_log_subscriber() from public, anon, authenticated;
revoke execute on function public.newsletter_log_suppression() from public, anon, authenticated;
revoke execute on function public.newsletter_edit_person(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.newsletter_log_subscriber() to service_role;
grant execute on function public.newsletter_log_suppression() to service_role;
grant execute on function public.newsletter_edit_person(text, jsonb, text) to service_role;
