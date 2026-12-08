-- Paid pay periods: the timesheet (/admin/schedule/timesheet) groups hours
-- into the bi-weekly pay periods payroll pays, and whoever runs payroll ticks
-- a period off once it has been paid. One row per paid period; unticking
-- deletes the row.
--
-- A period is identified by its first Monday (YYYY-MM-DD), the periodStart
-- of groupIntoPayPeriods in packages/schedule-core. The route checks that
-- the date sits on the pay-period cadence (PAY_PERIOD_ANCHOR ± n×14 days);
-- the table only enforces that it is a Monday.

create table public.pay_periods_paid (
  -- first Monday of the paid period
  period_start date primary key check (extract(isodow from period_start) = 1),
  -- lowercased email of the staff member who marked it paid
  paid_by text not null,
  paid_at timestamptz not null default now()
);

-- App access is service-role (bypasses RLS), gated in-route to admins and
-- holders of schedule:timesheet; these policies are the forward-looking
-- convention, same as the other schedule tables.
alter table public.pay_periods_paid enable row level security;

create policy "admins can select paid pay periods"
  on public.pay_periods_paid for select to authenticated using (public.is_admin());
create policy "admins can insert paid pay periods"
  on public.pay_periods_paid for insert to authenticated with check (public.is_admin());
create policy "admins can update paid pay periods"
  on public.pay_periods_paid for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy "admins can delete paid pay periods"
  on public.pay_periods_paid for delete to authenticated using (public.is_admin());

comment on table public.pay_periods_paid is
  'Bi-weekly pay periods marked paid on the timesheet. One row per period, keyed by its first Monday; no row = not paid yet.';
