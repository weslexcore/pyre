-- A person's own quick picks for task reminders.
--
-- The reminder picker on a task offers "In 1 hour", "Tomorrow, 9 AM" and
-- "In a week, 9 AM". Someone who always reaches for "In 3 days, 5 PM" can add
-- it, and finds it on every task, on any device. Theirs only: nobody else
-- sees it.
--
-- One row per pick: `amount` `unit`s from now, and for days and weeks the
-- time of day (Eastern) it lands on. Removing one deletes the row.
--
-- user_email follows a change of login email by name
-- (staff_email_carry_records). Written and read by
-- /api/admin/reminder-presets (apps/integrations); app access is
-- service-role, so the policies are the admin-only convention.

create table public.board_reminder_presets (
  id uuid primary key default gen_random_uuid(),
  -- Whose it is (staff email, lowercased).
  user_email text not null check (char_length(user_email) between 3 and 320),
  amount integer not null check (amount between 1 and 999),
  unit text not null check (unit in ('minute', 'hour', 'day', 'week')),
  -- 'HH:MM', 24-hour, Eastern. Null for minutes and hours, which count from
  -- the moment they are picked.
  at_time text check (at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  created_at timestamptz not null default now(),
  check ((unit in ('day', 'week')) = (at_time is not null)),
  unique nulls not distinct (user_email, amount, unit, at_time)
);

alter table public.board_reminder_presets enable row level security;

create policy "admins can select board reminder presets"
  on public.board_reminder_presets for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert board reminder presets"
  on public.board_reminder_presets for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can delete board reminder presets"
  on public.board_reminder_presets for delete
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the app relies on.
grant select, insert, update, delete on public.board_reminder_presets to service_role;

comment on table public.board_reminder_presets is
  'Quick picks a person added to the task reminder picker: an amount and unit from now, and a time of day for days and weeks. Offered on every task, to them only.';
