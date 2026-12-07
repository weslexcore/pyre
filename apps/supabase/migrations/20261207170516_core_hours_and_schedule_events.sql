-- Core hours and one-off schedule events: the staff schedule planned from the
-- dashboard instead of only from Momence.
--
-- Until now every shift the sync created came from Momence sessions and
-- private appointments, so the board could only be planned as far ahead as
-- Momence had classes. The admins now set the opening hours themselves on
-- /admin/schedule/opening-hours (and Pyre Agent can propose changes to them):
--
--   * core_hours: the regular week. "Open every Wednesday 16:00–20:00,
--     Thursday 08:00–12:00 and 16:00–20:00". Each row is one open span on one
--     weekday, optionally bounded by the dates it applies from/until (a
--     winter timetable, a summer one).
--   * schedule_events: one-off dates. kind 'open' adds hours (a private
--     event, a holiday opening); kind 'closed' takes core hours away (a
--     holiday, a maintenance day), all day when it has no times.
--
-- The hourly sync (apps/integrations lib/schedule/sync.ts) expands these into
-- open spans day by day and treats them exactly like Momence sessions: the
-- same set-up lead and shutdown buffer, the same merging and splitting into
-- shifts, the same staffing rules. Momence sessions and appointments still
-- add coverage on top (a booking is a booking), and a closure only removes
-- core hours, never a Momence booking.
--
-- Times are local wall-clock (America/New_York), like the shifts table.
-- The app reads and writes with the service role and gates edits on the
-- schedule's manage grant; the RLS policies are the forward-looking
-- convention the other schedule tables follow.

create table public.core_hours (
  id uuid primary key default gen_random_uuid(),
  -- 0 = Sunday .. 6 = Saturday (matches JS Date.getDay(), like time_off).
  day_of_week smallint not null check (day_of_week between 0 and 6),
  opens_at time not null,
  closes_at time not null check (closes_at > opens_at),
  -- Shown in the shift notes ("Open hours" when empty) and matched by the
  -- staffing rules' "title contains".
  label text check (label is null or char_length(label) <= 80),
  -- The dates (inclusive) this span applies between; null = open-ended.
  starts_on date,
  ends_on date,
  check (starts_on is null or ends_on is null or ends_on >= starts_on),
  notes text check (notes is null or char_length(notes) <= 500),
  -- Session emails of who added it and who last changed it.
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index core_hours_day_idx on public.core_hours (day_of_week);

create table public.schedule_events (
  id uuid primary key default gen_random_uuid(),
  event_date date not null,
  -- 'open' adds hours that day; 'closed' removes core hours that day.
  kind text not null check (kind in ('open', 'closed')),
  -- Both null = all day (closures only); otherwise both set.
  starts_at time,
  ends_at time,
  check ((starts_at is null) = (ends_at is null)),
  check (ends_at is null or ends_at > starts_at),
  check (kind = 'closed' or starts_at is not null),
  -- "Private event", "Thanksgiving"; shown in the shift notes.
  title text not null check (length(btrim(title)) > 0 and char_length(title) <= 120),
  -- For an 'open' event: how many people its shift needs, over the staffing
  -- rules. Null = the staffing rules decide.
  staff_needed smallint check (staff_needed is null or staff_needed between 0 and 20),
  notes text check (notes is null or char_length(notes) <= 500),
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index schedule_events_date_idx on public.schedule_events (event_date);

create trigger core_hours_set_updated_at
  before update on public.core_hours
  for each row execute function public.set_updated_at();
create trigger schedule_events_set_updated_at
  before update on public.schedule_events
  for each row execute function public.set_updated_at();

alter table public.core_hours enable row level security;
alter table public.schedule_events enable row level security;

create policy "admins can select core hours"
  on public.core_hours for select using (public.is_admin());
create policy "admins can insert core hours"
  on public.core_hours for insert with check (public.is_admin());
create policy "admins can update core hours"
  on public.core_hours for update using (public.is_admin());
create policy "admins can delete core hours"
  on public.core_hours for delete using (public.is_admin());

create policy "admins can select schedule events"
  on public.schedule_events for select using (public.is_admin());
create policy "admins can insert schedule events"
  on public.schedule_events for insert with check (public.is_admin());
create policy "admins can update schedule events"
  on public.schedule_events for update using (public.is_admin());
create policy "admins can delete schedule events"
  on public.schedule_events for delete using (public.is_admin());

comment on table public.core_hours is
  'The regular weekly opening hours (one open span per row). The shift sync turns them into shifts, like Momence sessions.';
comment on table public.schedule_events is
  'One-off dates: extra open hours (kind open) or closures that remove core hours (kind closed; all day without times).';

-- Shifts the sync generates now come from core hours and events as well as
-- Momence. The source value stays 'momence' (it means "maintained by the
-- sync"), and momence_session_ids also holds {type: 'hours'|'event', id:
-- '<row id>@<date>#<n>'} refs so a re-run matches the same shift.
comment on column public.shifts.momence_session_ids is
  'What the sync derived this shift from: Momence {type: session|appointment, id: number} and core hours/events {type: hours|event, id: text}.';

-- Edits to the opening hours go in the schedule change log.
alter table public.schedule_changes
  drop constraint schedule_changes_entity_type_check;

alter table public.schedule_changes
  add constraint schedule_changes_entity_type_check
    check (
      entity_type in (
        'shift', 'assignment', 'time_off', 'proposal', 'sync', 'request',
        'sub_request', 'agent_instructions', 'staff_prefs',
        'duty_assignment', 'duty_training', 'swap_offer', 'pay_period',
        'opening_hours'
      )
    );

-- Pyre Agent can propose changing the opening hours and adding shifts; like
-- every agent proposal, nothing changes until the person presses Apply.
alter table public.pyre_agent_actions
  drop constraint pyre_agent_actions_kind_check;
alter table public.pyre_agent_actions
  add constraint pyre_agent_actions_kind_check
  check (kind in (
    'board.create',
    'board_card.create',
    'board_card.update',
    'board_card.comment',
    'goal_kpi.measure',
    'inventory.update',
    'inventory.create',
    'inventory_order.create',
    'inventory_order.update',
    'inventory_order.receive',
    'schedule.review',
    'opening_hours.change',
    'schedule_shift.create'
  ));

-- How many days ahead the sync plans shifts. It was a fixed 21 days, as far
-- as Momence usually had classes; with core hours the board can go further.
insert into public.schedule_settings (key, days) values
  ('planning_horizon_days', 56)
on conflict (key) do nothing;
