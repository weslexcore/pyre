-- Sections on /admin/journeys, as on /admin/newsletters (newsletter_sections):
-- named, ordered headings, and each journey points at one. A journey with no
-- section sits in the unnamed group at the top of the page, which is where a
-- new one starts, so nothing moves until someone arranges it. journeys already
-- has its sort_order; it now orders the journeys within a section.
--
-- Deleting a section is refused by the route while journeys sit in it; the on
-- delete set null is the backstop.

create table public.journey_sections (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(btrim(name)) > 0 and char_length(name) <= 60),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.journey_sections is
  'Named, ordered headings /admin/journeys groups its journeys under; journeys point at them by section_id.';

create trigger journey_sections_set_updated_at
  before update on public.journey_sections
  for each row execute function public.set_updated_at();

alter table public.journey_sections enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select journey sections"
  on public.journey_sections for select
  to authenticated
  using (public.is_admin());

grant all on table public.journey_sections to service_role;

alter table public.journeys
  add column section_id uuid references public.journey_sections (id) on delete set null;

comment on column public.journeys.section_id is
  'The heading this journey sits under; null for the unnamed group at the top.';

create index journeys_section_idx on public.journeys (section_id);

-- The page says when a journey was last edited. Moving one edits nothing.
drop trigger journeys_set_updated_at on public.journeys;
create trigger journeys_set_updated_at
  before update on public.journeys
  for each row
  when (
    (to_jsonb(new) - array['section_id', 'sort_order'])
      is distinct from (to_jsonb(old) - array['section_id', 'sort_order'])
  )
  execute function public.set_updated_at();

-- Pyre Agent can propose arranging them (journey_section.change).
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
    'journey_section.change'
  ));
