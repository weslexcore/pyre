-- Staff names in two parts.
--
-- staff.display_name held the whole name as one string, so nothing could
-- greet someone by first name or sort by last name without guessing where to
-- split it. first_name and last_name are now what people edit (their own on
-- /admin/account, anyone's on /admin/users).
--
-- display_name stays, as "first last": every roster, email and agent read
-- uses it. A trigger keeps the three in step in both directions, so code that
-- still writes only display_name (a deployment older than this migration, a
-- seed script) also leaves good first and last names behind.

alter table public.staff
  add column first_name text not null default '',
  add column last_name text not null default '';

comment on column public.staff.first_name is
  'First name, as the person writes it. Edit this and last_name; display_name follows.';
comment on column public.staff.last_name is
  'Last name; empty when none is known.';
comment on column public.staff.display_name is
  'Full name, kept as "first_name last_name" by the staff_sync_names trigger. Writing it alone splits it at the first space.';

-- Split what is there: the first word, then the rest. display_name itself is
-- left as it is.
update public.staff
set first_name = split_part(btrim(regexp_replace(display_name, '\s+', ' ', 'g')), ' ', 1),
    last_name = btrim(
      regexp_replace(btrim(regexp_replace(display_name, '\s+', ' ', 'g')), '^\S+', '')
    );

create or replace function public.staff_sync_names()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  parts_written boolean;
  whole text;
begin
  new.first_name := btrim(new.first_name);
  new.last_name := btrim(new.last_name);

  if tg_op = 'INSERT' then
    parts_written := new.first_name <> '' or new.last_name <> '';
  else
    parts_written := new.first_name is distinct from old.first_name
      or new.last_name is distinct from old.last_name;
  end if;

  if parts_written then
    whole := btrim(new.first_name || ' ' || new.last_name);
    -- Never leave someone nameless: both parts blank keeps the old name.
    if whole <> '' then
      new.display_name := whole;
    end if;
  elsif tg_op = 'INSERT' or new.display_name is distinct from old.display_name then
    whole := btrim(regexp_replace(new.display_name, '\s+', ' ', 'g'));
    new.first_name := split_part(whole, ' ', 1);
    new.last_name := btrim(regexp_replace(whole, '^\S+', ''));
  end if;

  return new;
end;
$$;

comment on function public.staff_sync_names() is
  'Keeps staff.display_name equal to "first_name last_name": composes it when a part changes, splits it when only display_name is written.';

create trigger staff_sync_names
  before insert or update of display_name, first_name, last_name on public.staff
  for each row execute function public.staff_sync_names();
