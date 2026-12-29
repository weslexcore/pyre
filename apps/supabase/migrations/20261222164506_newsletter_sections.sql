-- Sections on /admin/newsletters.
--
-- The issues get the shelf the boards index has (board_sections): named,
-- ordered headings, and each issue points at one, at a position within it.
-- An issue with no section sits in the unnamed group at the top of the page,
-- which is where a new one starts. sort_order 0 (never placed) comes before
-- every placed issue, newest first, so nothing moves until someone arranges it.
--
-- Deleting a section is refused by the route while issues sit in it; the on
-- delete set null is the backstop.

create table public.newsletter_sections (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(btrim(name)) > 0 and char_length(name) <= 60),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.newsletter_sections is
  'Named, ordered headings /admin/newsletters groups its issues under; issues point at them by section_id.';

create trigger newsletter_sections_set_updated_at
  before update on public.newsletter_sections
  for each row execute function public.set_updated_at();

alter table public.newsletter_sections enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select newsletter sections"
  on public.newsletter_sections for select
  to authenticated
  using (public.is_admin());

grant all on table public.newsletter_sections to service_role;

alter table public.newsletters
  add column section_id uuid references public.newsletter_sections (id) on delete set null,
  add column sort_order integer not null default 0;

comment on column public.newsletters.section_id is
  'The heading this issue sits under; null for the unnamed group at the top.';

create index newsletters_section_idx on public.newsletters (section_id);

-- updated_at is the version an edit is made against (an unsaved draft kept in
-- the browser, an edit Pyre Agent suggested). Filing an issue changes none of
-- its words, so it must not look like a newer version.
drop trigger newsletters_set_updated_at on public.newsletters;
create trigger newsletters_set_updated_at
  before update on public.newsletters
  for each row
  when (
    (to_jsonb(new) - array['section_id', 'sort_order'])
      is distinct from (to_jsonb(old) - array['section_id', 'sort_order'])
  )
  execute function public.set_updated_at();

-- Pyre Agent can propose arranging them (newsletter_section.change).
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
    'newsletter_section.change'
  ));
