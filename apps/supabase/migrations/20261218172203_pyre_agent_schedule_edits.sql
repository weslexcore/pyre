-- Pyre Agent can propose changes to the live staff schedule: who is on a
-- shift and the duties they hold (schedule_crew.change), decisions on shift
-- requests, hours changes, sub requests and swap offers
-- (schedule_request.decide), and time off and shift preferences
-- (schedule_availability.change). Like every agent proposal, each is stored
-- in pyre_agent_actions and nothing changes until the person presses Apply,
-- which replays the dashboard's own routes as them. This only widens the
-- kinds the table accepts.
alter table public.pyre_agent_actions
  drop constraint pyre_agent_actions_kind_check;
alter table public.pyre_agent_actions
  add constraint pyre_agent_actions_kind_check
  check (kind in (
    'board.create',
    'board_card.create',
    'board_card.update',
    'board_card.comment',
    'goal_kpi.measure',
    'inventory.update',
    'inventory.create',
    'inventory_order.create',
    'inventory_order.update',
    'inventory_order.receive',
    'schedule.review',
    'opening_hours.change',
    'schedule_shift.create',
    'schedule_crew.change',
    'schedule_request.decide',
    'schedule_availability.change'
  ));
