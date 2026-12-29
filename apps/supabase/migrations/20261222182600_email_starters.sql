-- /admin/email-templates: templates people make, and sections to file them all in.
--
--   email_starters           a starting point for a newsletter or a journey
--                            email, made in the block editor. Choosing one
--                            copies its content; it never sends by itself, and
--                            changing or deleting it changes nothing made from it
--   email_template_sections  named, ordered headings, as newsletter_sections
--   email_template_places    where each template sits: a coded one by its
--                            registry key (it has no row of its own to hold
--                            this), a starter by its id
--
-- A coded template with no place is in the unnamed group at the top, in
-- registry order, so nothing moves until someone arranges it. The app adds the
-- missing places before it writes an order. Deleting a section is refused by
-- the route while templates sit in it; the on delete set null is the backstop.

create table public.email_starters (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0 and char_length(name) <= 80),
  -- A journey or newsletter email (lib/email/journeys/schema.ts, blockContentSchema).
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.email_starters is
  'Templates made on /admin/email-templates to start a newsletter or journey email from; copied, never sent.';

create trigger email_starters_set_updated_at
  before update on public.email_starters
  for each row execute function public.set_updated_at();

create table public.email_template_sections (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(btrim(name)) > 0 and char_length(name) <= 60),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.email_template_sections is
  'Named, ordered headings /admin/email-templates groups its templates under (email_template_places.section_id).';

create trigger email_template_sections_set_updated_at
  before update on public.email_template_sections
  for each row execute function public.set_updated_at();

create table public.email_template_places (
  id text primary key,
  starter_id uuid unique references public.email_starters (id) on delete cascade,
  section_id uuid references public.email_template_sections (id) on delete set null,
  sort_order integer not null default 0,
  check (starter_id is null or id = starter_id::text)
);

comment on table public.email_template_places is
  'The section and position of each template on /admin/email-templates, by registry key or email_starters id.';

create index email_template_places_section_idx on public.email_template_places (section_id);

alter table public.email_starters enable row level security;
alter table public.email_template_sections enable row level security;
alter table public.email_template_places enable row level security;

-- App access is service-role (bypasses RLS); admins may read them.
create policy "admins can select email starters"
  on public.email_starters for select
  to authenticated
  using (public.is_admin());

create policy "admins can select email template sections"
  on public.email_template_sections for select
  to authenticated
  using (public.is_admin());

create policy "admins can select email template places"
  on public.email_template_places for select
  to authenticated
  using (public.is_admin());

grant all on table public.email_starters to service_role;
grant all on table public.email_template_sections to service_role;
grant all on table public.email_template_places to service_role;
