-- Overtime and holiday pay.
--
-- Until now every hour on the timesheet was priced at the person's
-- staff.pay_rate. Two kinds of hours can now pay more:
--
--   * Special-day pay: a schedule_events row (a holiday, extra open hours,
--     any special day) can carry a pay rule for the hours worked on the days
--     it lands on: either a multiplier of each person's own rate (1.5 = time
--     and a half) or a set hourly rate. A set rate never lowers anyone's pay
--     (people above it keep their own rate), and a person on a 0 rate
--     (founders) stays at 0 either way. pay_mode and pay_value are both null
--     (no extra pay) or both set.
--
--   * Overtime: hours a person works past a weekly threshold, in the Monday
--     to Sunday weeks the timesheet already uses, pay a multiplier or a set
--     rate. Held in pay_settings, a single-row table (schedule_settings rows
--     hold one value each; overtime needs four that change together). Off
--     until an admin turns it on.
--
-- An hour that is both overtime and on a special day is paid the higher of
-- the two rates, not both stacked. The math lives in packages/schedule-core
-- (pay.ts) and runs where amounts are shown: the timesheet, schedule
-- insights, the business overview's labor cost and Pyre Agent.
--
-- Pay rules are payroll settings: the app edits them only for admins.

-- ---- Special-day pay ----

alter table public.schedule_events
  add column pay_mode text
    constraint schedule_events_pay_mode_check check (pay_mode in ('multiplier', 'rate')),
  add column pay_value numeric(6, 2);

alter table public.schedule_events
  add constraint schedule_events_pay_set_check
    check ((pay_mode is null) = (pay_value is null));

-- A multiplier from 1x to 5x; a set rate in dollars an hour, like pay_rate.
alter table public.schedule_events
  add constraint schedule_events_pay_value_check
    check (
      pay_mode is null
      or (pay_mode = 'multiplier' and pay_value between 1 and 5)
      or (pay_mode = 'rate' and pay_value > 0)
    );

comment on column public.schedule_events.pay_mode is
  'Extra pay for hours worked on the days this special day lands on: multiplier (of each person''s pay_rate) or rate (a set hourly rate, never below the person''s own). Null = normal pay.';
comment on column public.schedule_events.pay_value is
  'The multiplier (1 to 5) or the hourly rate in dollars for pay_mode; null when pay_mode is null.';

-- ---- Overtime ----

create table public.pay_settings (
  -- Exactly one row: the primary key can only be true.
  id boolean primary key default true check (id),
  overtime_enabled boolean not null default false,
  -- Hours in a Monday-to-Sunday week after which hours count as overtime.
  overtime_after_hours numeric(4, 1) not null default 40
    check (overtime_after_hours > 0 and overtime_after_hours <= 80),
  overtime_mode text not null default 'multiplier'
    check (overtime_mode in ('multiplier', 'rate')),
  overtime_value numeric(6, 2) not null default 1.5,
  check (
    (overtime_mode = 'multiplier' and overtime_value between 1 and 5)
    or (overtime_mode = 'rate' and overtime_value > 0)
  ),
  -- Dashboard email of the admin who last changed it.
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.pay_settings (id) values (true) on conflict (id) do nothing;

create trigger pay_settings_set_updated_at
  before update on public.pay_settings
  for each row execute function public.set_updated_at();

-- The app reads and writes with the service role and gates edits to admins;
-- these policies follow the other schedule tables' convention. No insert or
-- delete policy: the one row is created here and never removed.
alter table public.pay_settings enable row level security;

create policy "admins can select pay settings"
  on public.pay_settings for select to authenticated using (public.is_admin());
create policy "admins can update pay settings"
  on public.pay_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.pay_settings to service_role;

comment on table public.pay_settings is
  'Payroll rules, one row: weekly overtime (off by default) as a threshold plus a multiplier or set hourly rate.';
