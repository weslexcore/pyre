-- Shift slots: the shifts a regular week is staffed with, set per weekday on
-- /admin/schedule/opening-hours beside that day's core hours.
--
-- Core hours say when the doors are open; without slots the shift sync pads
-- them into shifts (set-up lead before, shutdown after). A slot says exactly
-- which shift to run instead: "Thursday Morning 6:30–12:30, needs 2, usually
-- Sarah and Omar". On a weekday that has slots, the sync creates that day's
-- shifts from the slots and not from the core hours; Momence sessions that
-- fall inside a slot are covered by it, and anything outside every slot still
-- gets a shift of its own. A one-off closure drops a slot when it covers more
-- than half of it (all of them when it is all day).
--
-- The regulars (shift_slot_staff) are the people who usually work the slot.
-- They are shown with the slot, and the AI drafter treats them as the first
-- choice for that shift when they are free; nobody is assigned automatically.
--
-- Times are local wall-clock (America/New_York). The app reads and writes
-- with the service role and gates edits on the schedule's manage grant; the
-- RLS policies are the forward-looking convention of the schedule tables.

create table public.shift_slots (
  id uuid primary key default gen_random_uuid(),
  -- 0 = Sunday .. 6 = Saturday (matches JS Date.getDay(), like core_hours).
  day_of_week smallint not null check (day_of_week between 0 and 6),
  -- The shift's name on the board ("Morning", "Evening close"); same cap as shifts.label.
  label text not null check (length(btrim(label)) > 0 and char_length(label) <= 40),
  starts_at time not null,
  ends_at time not null check (ends_at > starts_at),
  -- The shift's head count; outranks the staffing rules.
  staff_needed smallint not null default 2 check (staff_needed between 0 and 20),
  -- Copied into the shift's notes (what the slot is for, what it covers).
  notes text check (notes is null or char_length(notes) <= 500),
  -- The dates (inclusive) the slot runs between; null = open-ended.
  starts_on date,
  ends_on date,
  check (starts_on is null or ends_on is null or ends_on >= starts_on),
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index shift_slots_day_idx on public.shift_slots (day_of_week);

-- Who usually works each slot, in the order they were picked.
create table public.shift_slot_staff (
  slot_id uuid not null references public.shift_slots (id) on delete cascade,
  staff_id uuid not null references public.staff (id) on delete cascade,
  position smallint not null default 0,
  primary key (slot_id, staff_id)
);

create index shift_slot_staff_staff_idx on public.shift_slot_staff (staff_id);

create trigger shift_slots_set_updated_at
  before update on public.shift_slots
  for each row execute function public.set_updated_at();

alter table public.shift_slots enable row level security;
alter table public.shift_slot_staff enable row level security;

create policy "admins can select shift slots"
  on public.shift_slots for select using (public.is_admin());
create policy "admins can insert shift slots"
  on public.shift_slots for insert with check (public.is_admin());
create policy "admins can update shift slots"
  on public.shift_slots for update using (public.is_admin());
create policy "admins can delete shift slots"
  on public.shift_slots for delete using (public.is_admin());

create policy "admins can select shift slot staff"
  on public.shift_slot_staff for select using (public.is_admin());
create policy "admins can insert shift slot staff"
  on public.shift_slot_staff for insert with check (public.is_admin());
create policy "admins can update shift slot staff"
  on public.shift_slot_staff for update using (public.is_admin());
create policy "admins can delete shift slot staff"
  on public.shift_slot_staff for delete using (public.is_admin());

comment on table public.shift_slots is
  'The shifts a regular week is staffed with, per weekday. On a day with slots the shift sync creates shifts from them instead of padding the core hours.';
comment on table public.shift_slot_staff is
  'The regulars of a shift slot: who usually works it. The AI drafter prefers them; nobody is assigned automatically.';
