-- The schedule change log accepts both pay-period rows and opening-hours rows.
--
-- 20261207170012_schedule_changes_pay_periods added 'pay_period' to the
-- entity_type check, and 20261207170516_core_hours_and_schedule_events
-- (written alongside it) rebuilt the same check with 'opening_hours' but
-- without 'pay_period'. This puts both back, so ticking a pay period paid
-- and editing the opening hours are each logged.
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
