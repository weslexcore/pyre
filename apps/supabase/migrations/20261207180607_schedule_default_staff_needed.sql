-- One default head count instead of staffing rules.
--
-- Shifts used to get their "people needed" from an ordered list of staffing
-- rules (staffing_rules, edited on the schedule settings page). With shift
-- slots each regular shift now carries its own count, and a one-off open day
-- can carry one too, so the rules only ever reached the leftovers: shifts
-- padded from opening hours on a day without slots, and Momence sessions
-- outside every slot. Those now take a single default the admins set on the
-- settings page (default_staff_needed below), and a count set by hand on a
-- shift still wins.
--
-- schedule_settings rows hold exactly one kind of value; this adds a fourth,
-- a head count. staffing_rules is left in place, unused.

alter table public.schedule_settings
  add column count integer check (count between 0 and 20);

comment on column public.schedule_settings.count is
  'Head-count settings (default_staff_needed: people on a shift not from a slot); null for the other kinds.';

alter table public.schedule_settings
  drop constraint schedule_settings_one_value_check;

alter table public.schedule_settings
  add constraint schedule_settings_one_value_check
    check (num_nonnulls(enabled, minutes, days, count) = 1);

-- The fallback the rules used when none matched, so nothing changes for a
-- shift the rules never reached.
insert into public.schedule_settings (key, count) values
  ('default_staff_needed', 2)
on conflict (key) do nothing;

comment on table public.staffing_rules is
  'Superseded by shift slot counts and schedule_settings.default_staff_needed (20261207180607). Kept, unused.';
