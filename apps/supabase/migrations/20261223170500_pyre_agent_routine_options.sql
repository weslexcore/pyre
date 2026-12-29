-- Pyre Agent routines: sections, more schedules, and what each may do.
--
-- 1. pyre_agent_routine_sections: named, ordered headings on
--    /admin/ask/routines, like the newsletters' (newsletter_sections). Routines
--    are private, so the sections are too: each belongs to one person.
--    sort_order 0 (never placed) comes before every placed routine.
--
-- 2. Schedules: every N days, weeks or months counted from a start date (every
--    other Monday), several hours a day, days 29 to 31 (a shorter month runs on
--    its last day, so 31 is "the last day"), and a weekday of the month (the
--    first Monday, the last Friday: month_week with the day in weekdays).
--
-- 3. tools_off, approval and auto_approve: the groups of tools a routine goes
--    without, and which of the changes it proposes apply without Apply. Names
--    are checked in the app (lib/pyre-agent/chat-capabilities, ./types).

create table public.pyre_agent_routine_sections (
  id uuid primary key default gen_random_uuid(),
  owner_email text not null check (char_length(owner_email) between 3 and 320),
  name text not null check (length(btrim(name)) > 0 and char_length(name) <= 60),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pyre_agent_routine_sections_name_key unique (owner_email, name)
);

comment on table public.pyre_agent_routine_sections is
  'Named, ordered headings a person groups their own Pyre Agent routines under; routines point at them by section_id.';

create trigger pyre_agent_routine_sections_set_updated_at
  before update on public.pyre_agent_routine_sections
  for each row execute function public.set_updated_at();

alter table public.pyre_agent_routine_sections enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select pyre agent routine sections"
  on public.pyre_agent_routine_sections for select
  to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.pyre_agent_routine_sections to service_role;

alter table public.pyre_agent_routines
  add column section_id uuid references public.pyre_agent_routine_sections (id) on delete set null,
  add column sort_order integer not null default 0,
  add column repeat_every smallint not null default 1 check (repeat_every between 1 and 30),
  add column start_date date,
  add column month_week smallint check (month_week between 1 and 5),
  add column extra_hours smallint[] not null default '{}'
    check (0 <= all (extra_hours) and 23 >= all (extra_hours) and cardinality(extra_hours) <= 11),
  add column tools_off text[] not null default '{}' check (cardinality(tools_off) <= 32),
  add column approval text not null default 'settings'
    check (approval in ('settings', 'ask', 'chosen')),
  add column auto_approve text[] not null default '{}' check (cardinality(auto_approve) <= 64),
  add constraint pyre_agent_routines_start_date_check
    check (repeat_every = 1 or start_date is not null);

create index pyre_agent_routines_section_idx on public.pyre_agent_routines (section_id);

alter table public.pyre_agent_routines
  drop constraint pyre_agent_routines_month_day_check;

alter table public.pyre_agent_routines
  add constraint pyre_agent_routines_month_day_check
  check (month_day is null or month_day between 1 and 31);

alter table public.pyre_agent_routines
  drop constraint pyre_agent_routines_monthly_day_check;

alter table public.pyre_agent_routines
  add constraint pyre_agent_routines_monthly_day_check
  check (
    frequency <> 'monthly'
    or month_day is not null
    or (month_week is not null and cardinality(weekdays) = 1)
  );

comment on column public.pyre_agent_routines.repeat_every is
  'Runs every this many days, weeks or months (by frequency), counted from start_date.';

comment on column public.pyre_agent_routines.month_week is
  'Monthly on a weekday: 1 to 4 for the first to fourth of the month, 5 for the last; the day is in weekdays.';

comment on column public.pyre_agent_routines.extra_hours is
  'Later hours of the day it also runs at, Eastern, besides hour.';

comment on column public.pyre_agent_routines.tools_off is
  'Groups of tools its runs go without; anything not named is available.';

comment on column public.pyre_agent_routines.approval is
  'How changes its runs propose are approved: settings (the owner''s preferences), ask (wait for Apply) or chosen (the kinds in auto_approve apply at once, the rest wait).';
