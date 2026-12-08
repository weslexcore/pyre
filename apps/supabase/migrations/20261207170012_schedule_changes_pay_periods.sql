-- The schedule change log gains pay-period rows: ticking a pay period paid
-- (or unpaid again) on the timesheet is logged with who did it, so the
-- change log (/admin/schedule/changes) shows who marked payroll as paid.
alter table public.schedule_changes
  drop constraint schedule_changes_entity_type_check;
alter table public.schedule_changes
  add constraint schedule_changes_entity_type_check
    check (
      entity_type in (
        'shift', 'assignment', 'time_off', 'proposal', 'sync', 'request',
        'sub_request', 'agent_instructions', 'staff_prefs',
        'duty_assignment', 'duty_training', 'swap_offer', 'pay_period'
      )
    );
