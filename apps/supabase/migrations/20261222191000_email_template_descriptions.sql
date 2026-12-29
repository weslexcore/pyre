-- What each template on /admin/email-templates is for, in the team's words,
-- shown on its card. Null until someone writes one: an email the app sends then
-- shows the description it ships with, and a template someone made shows none.

alter table public.email_template_places
  add column description text
  check (length(btrim(description)) > 0 and char_length(description) <= 300);

comment on column public.email_template_places.description is
  'What the template is for, as staff wrote it; null shows the one it ships with, if any.';

comment on table public.email_template_places is
  'The section, position and description of each template on /admin/email-templates, by registry key or email_starters id.';

-- Pyre Agent can propose arranging the templates, making one, and changing one
-- someone made (email_template_section.change, email_template.create, email_template.change).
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
    'email_template.change'
  ));
