-- Whether a shift needs a shift lead on it.
--
-- The board warns when nobody on a staffed shift can lead it. Some shifts
-- (a set-up, a deep clean) don't need one, so it becomes a setting: on the
-- shift slot, which its shifts follow through the shift sync, and on a single
-- shift. Everything already saved keeps needing a lead.
--
-- needs_shift_lead_manual marks a shift whose setting was changed by hand:
-- the sync leaves it alone, as staff_needed_manual does for the head count.

alter table public.shift_slots
  add column needs_shift_lead boolean not null default true;

alter table public.shifts
  add column needs_shift_lead boolean not null default true,
  add column needs_shift_lead_manual boolean not null default false;
