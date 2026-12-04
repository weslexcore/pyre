-- Shift note templates: admin-configured starting points for a shift note.
--
-- Many notes follow the same shape every shift — an end-of-night towel
-- count, an opening checklist, a closing handover. Admins write those shapes
-- once on /admin/shift-notes (the Templates panel), and the composer offers
-- them as a "Start from a template" picker: choosing one fills the note's
-- text with the template's body, which the writer then completes and posts
-- as an ordinary note. A note keeps no link to the template it started from;
-- editing or deleting a template never changes a note already posted.
--
-- Access is enforced in the app (/api/admin/shift-note-templates): everyone
-- who holds /admin/shift-notes reads the active templates; only admins
-- create, edit, reorder, archive and delete them. The app reads and writes
-- with the service role; the RLS policies below are the forward-looking
-- convention the other shift note tables follow.

create table public.shift_note_templates (
  id uuid primary key default gen_random_uuid(),
  -- What the picker shows ("End of night count").
  name text not null check (length(btrim(name)) > 0 and char_length(name) <= 120),
  -- The text a note starts from; same cap as shift_notes.body.
  body text not null check (length(btrim(body)) > 0 and char_length(body) <= 8000),
  -- Picker order, lowest first; ties fall back to the name.
  sort_order integer not null default 0,
  -- Archived templates stay for the admins but leave the picker.
  active boolean not null default true,
  -- Session emails of the admin who wrote it and who last changed it.
  created_by text not null check (char_length(created_by) between 3 and 320),
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index shift_note_templates_order_idx
  on public.shift_note_templates (active, sort_order, name);

create trigger shift_note_templates_set_updated_at
  before update on public.shift_note_templates
  for each row execute function public.set_updated_at();

alter table public.shift_note_templates enable row level security;

create policy "admins can select shift note templates"
  on public.shift_note_templates for select
  using (public.is_admin());

create policy "admins can insert shift note templates"
  on public.shift_note_templates for insert
  with check (public.is_admin());

create policy "admins can update shift note templates"
  on public.shift_note_templates for update
  using (public.is_admin());

create policy "admins can delete shift note templates"
  on public.shift_note_templates for delete
  using (public.is_admin());

comment on table public.shift_note_templates is
  'Admin-configured starting text for shift notes (/admin/shift-notes). The composer offers the active ones; picking one fills the note body. Notes keep no link to the template.';
