-- One-off days become special days: they can repeat, and a new kind, label,
-- marks a day on the schedule without changing any shifts. Payday moves here.
--
-- schedule_events (the one-off open days and closures on the schedule
-- settings page) gains:
--
--   * kind 'label': a colored marker on the schedule ("Payday", "Inventory
--     count", "Staff meeting"), all day or between times. The shift sync
--     ignores labels; only 'open' and 'closed' change the shifts.
--   * color: which of a small palette the board draws it in. Null means the
--     kind's own color (gold for open, red for closed).
--   * repeats: repeat_unit week / month / year, every repeat_every of them,
--     starting from event_date and ending on repeat_until (inclusive; null =
--     no end). A monthly repeat lands on repeat_days_of_month (31 = the
--     month's last day; empty = event_date's day). business_day_rule moves a
--     date that falls on a weekend or a Federal Reserve bank holiday to the
--     business day before or after, the rule paydays have always used.
--
-- Payday was its own setting (pay_schedule, edited on the settings page). It
-- becomes a repeating "Payday" label below, converted from the saved
-- schedule, so the board, the calendar feed and Pyre Agent read paydays the
-- same way as any other label. pay_schedule is left in place, unused.

-- Labels may be all day; only an open event needs times.
alter table public.schedule_events
  drop constraint schedule_events_check2;
alter table public.schedule_events
  add constraint schedule_events_open_needs_times_check
    check (kind <> 'open' or starts_at is not null);

alter table public.schedule_events
  drop constraint schedule_events_kind_check;
alter table public.schedule_events
  add constraint schedule_events_kind_check
    check (kind in ('open', 'closed', 'label'));

-- A head count only means something on extra open hours.
alter table public.schedule_events
  add constraint schedule_events_staff_needed_open_check
    check (kind = 'open' or staff_needed is null);

alter table public.schedule_events
  add column color text
    check (color is null or color in ('gold', 'sage', 'red', 'blue', 'purple', 'gray')),
  add column repeat_unit text
    check (repeat_unit is null or repeat_unit in ('week', 'month', 'year')),
  add column repeat_every smallint not null default 1
    check (repeat_every between 1 and 12),
  add column repeat_days_of_month smallint[] not null default '{}'
    check (
      repeat_days_of_month <@ '{1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31}'::smallint[]
    ),
  add column repeat_until date,
  add column business_day_rule text not null default 'none'
    check (business_day_rule in ('before', 'after', 'none'));

alter table public.schedule_events
  add constraint schedule_events_repeat_until_check
    check (repeat_until is null or repeat_until >= event_date);

comment on column public.schedule_events.kind is
  'open adds hours that day; closed removes core hours and the slots it mostly covers; label only marks the day on the schedule.';
comment on column public.schedule_events.repeat_unit is
  'Null = this date only; week / month / year repeat every repeat_every of them from event_date until repeat_until.';
comment on column public.schedule_events.business_day_rule is
  'A repeat landing on a weekend or bank holiday moves to the business day before or after, or stays (none).';

-- The saved pay schedule, as a repeating Payday label. Weekly and biweekly
-- schedules step from their anchor payday; twice-a-month and monthly ones
-- land on their days of the month, starting this month.
insert into public.schedule_events (
  event_date, kind, title, color, notes,
  repeat_unit, repeat_every, repeat_days_of_month, business_day_rule, created_by
)
select
  case
    when p.frequency in ('weekly', 'biweekly') then p.anchor_date
    else date_trunc('month', current_date)::date
  end,
  'label',
  'Payday',
  'sage',
  'Converted from the pay schedule setting.',
  case when p.frequency in ('weekly', 'biweekly') then 'week' else 'month' end,
  case when p.frequency = 'biweekly' then 2 else 1 end,
  case when p.frequency in ('semimonthly', 'monthly') then p.days_of_month else '{}' end,
  p.shift_rule,
  'migration'
from public.pay_schedule p
where p.enabled;

comment on table public.pay_schedule is
  'Superseded by the repeating Payday label in schedule_events (20261207175452). Kept, unused.';
