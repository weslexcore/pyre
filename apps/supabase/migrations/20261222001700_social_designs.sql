-- Social and print designs move into the database.
--
-- Pyre's Instagram posts, menus, signs and cards were files in apps/social,
-- edited and exported on a developer's machine. This makes them records the
-- dashboard owns: /admin/social lists them, renders each one at its sizes,
-- exports PNG/JPG in the browser, and creates or revises a design with AI from
-- a short brief. Pyre Agent reads and writes them through the same store
-- (src/lib/social/designs.ts).
--
--   * social_designs          — one row per design. `files` holds its code,
--                               {"html": ..., "css": ...}: the body markup (one
--                               or more <section class="page" data-page="N">)
--                               and its stylesheet, drawn over the shared brand
--                               CSS. The app sanitizes the markup on save (no
--                               scripts, no event handlers, no remote URLs) and
--                               renders it in a sandboxed frame that runs no
--                               scripts. `sizes` lists the artboards it exports
--                               at ([{"size": "square", "format": "png"}]).
--                               `kind` groups the gallery; a "template" is a
--                               design meant to be copied. `revision` is bumped
--                               on every save, which is compare-and-swap on it.
--                               Archived designs keep their row and history.
--   * social_design_revisions — a full snapshot per save. Never updated or
--                               deleted.
--
-- Access: the integrations app uses the service role. Signed-in staff who
-- hold /admin/social may read and write these tables directly, one policy per
-- operation.
--
-- Seed: none. The page imports the existing apps/social designs on request.

-- ---------------------------------------------------------------------------
-- social_designs
-- ---------------------------------------------------------------------------

create table public.social_designs (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  kind text not null check (
    kind in ('post', 'story', 'menu', 'card', 'sign', 'flyer', 'template')
  ),
  title text not null check (char_length(title) between 1 and 200),
  description text not null default '' check (char_length(description) <= 2000),
  sizes jsonb not null default '[]'::jsonb check (jsonb_typeof(sizes) = 'array'),
  pages integer not null default 1 check (pages between 1 and 40),
  files jsonb not null check (
    jsonb_typeof(files) = 'object'
    and jsonb_typeof(files -> 'html') = 'string'
    and jsonb_typeof(files -> 'css') = 'string'
  ),
  template_slug text,
  revision integer not null default 1 check (revision > 0),
  created_by text,
  updated_by text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.social_designs is
  'Social posts, menus, signs and cards as HTML and CSS (files), edited and exported on /admin/social; sanitized and validated by the integrations app (src/lib/social).';

create index social_designs_kind_idx on public.social_designs (kind) where archived_at is null;

alter table public.social_designs enable row level security;

create policy "social editors can select designs"
  on public.social_designs for select
  to authenticated
  using (public.has_page('/admin/social'));

create policy "social editors can insert designs"
  on public.social_designs for insert
  to authenticated
  with check (public.has_page('/admin/social'));

create policy "social editors can update designs"
  on public.social_designs for update
  to authenticated
  using (public.has_page('/admin/social'))
  with check (public.has_page('/admin/social'));

create policy "social editors can delete designs"
  on public.social_designs for delete
  to authenticated
  using (public.has_page('/admin/social'));

create trigger social_designs_set_updated_at
  before update on public.social_designs
  for each row execute function public.set_updated_at();

grant select, insert, update, delete on table public.social_designs to service_role;

-- ---------------------------------------------------------------------------
-- social_design_revisions
-- ---------------------------------------------------------------------------

create table public.social_design_revisions (
  id uuid primary key default gen_random_uuid(),
  design_id uuid not null references public.social_designs (id) on delete cascade,
  revision integer not null check (revision > 0),
  title text not null,
  sizes jsonb not null,
  pages integer not null,
  files jsonb not null,
  edited_by text,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (design_id, revision)
);

comment on table public.social_design_revisions is
  'A snapshot of a social design per save (history on /admin/social/<slug>).';

alter table public.social_design_revisions enable row level security;

create policy "social editors can select design revisions"
  on public.social_design_revisions for select
  to authenticated
  using (public.has_page('/admin/social'));

create policy "social editors can insert design revisions"
  on public.social_design_revisions for insert
  to authenticated
  with check (public.has_page('/admin/social'));

grant select, insert, update, delete on table public.social_design_revisions to service_role;
