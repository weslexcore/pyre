-- Pyre Agent can propose changes to the mailing list and its segments, as the
-- person asking and only with the Subscribers page.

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
    'board_section.change',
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
    'schedule_availability.change',
    'memory.create',
    'memory.update',
    'memory.delete',
    'newsletter_section.change',
    'journey_section.change',
    'email_template_section.change',
    'email_template.create',
    'email_template.change',
    'subscriber.add',
    'subscriber.change',
    'subscriber.unsubscribe',
    'segment.create',
    'segment.change',
    'segment.remove'
  ));

-- Adding someone emails them, and an unsubscribe can't be undone from here, so
-- these wait for Apply even with auto-approve on, until a person says otherwise.
alter table public.pyre_agent_preferences
  alter column always_ask set default array[
    'board.create',
    'board_section.change',
    'schedule.review',
    'opening_hours.change',
    'schedule_shift.create',
    'schedule_crew.change',
    'schedule_request.decide',
    'subscriber.add',
    'subscriber.unsubscribe',
    'segment.remove'
  ]::text[];

-- Everyone who chose already did so before these existed.
update public.pyre_agent_preferences
set always_ask = always_ask || array['subscriber.add', 'subscriber.unsubscribe', 'segment.remove']::text[];
