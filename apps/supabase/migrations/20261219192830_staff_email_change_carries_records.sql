-- A staff email change takes the person's records with it.
--
-- Rows all over the schema name a person by their login email (shift note
-- authors, task owners and assignees, notification inboxes, Pyre Agent chats,
-- every created_by/updated_by). Changing staff.email alone left all of those
-- pointing at the old address, so the person lost their own notes, tasks and
-- chats. Now that people can change their own email on /admin/account, an
-- update of staff.email moves those references in the same transaction: the
-- change and the move both happen, or neither does.
--
-- Columns are found by name in the catalog, not listed, so a table added later
-- is covered as long as it follows the naming used here:
--   text    *_by, actor, actor_email, author_email, owner_email, user_email,
--           recipient_email, asker_email, shared_with_email
--   text[]  *emails
-- plus a few named exceptions below. Only a value exactly equal to the old
-- login email is touched. Addresses of customers and partners (guest
-- profiles, email sends and suppressions, newsletter, referrals, lost and
-- found owners) are a different thing and are left alone, as is the detail
-- JSON of past events.

-- The move is not an edit of the notes, cards and documents it touches, so it
-- must not mark them all updated just now. set_updated_at (the trigger
-- function every table shares) stands aside while this transaction-local
-- setting is on; nothing else sets it.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  if current_setting('pyre.keep_updated_at', true) = 'on' then
    return new;
  end if;
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.staff_email_carry_records()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target record;
  stale record;
begin
  perform set_config('pyre.keep_updated_at', 'on', true);

  -- One update per table, all its columns at once: board_cards keeps
  -- owner_email and assignee_emails in step with a trigger, which would undo
  -- a column-by-column change.
  for target in
    select
      c.table_name,
      string_agg(
        case when c.data_type = 'ARRAY'
          then format('%1$I = array_replace(%1$I, $1, $2)', c.column_name)
          else format('%1$I = case when %1$I = $1 then $2 else %1$I end', c.column_name)
        end, ', '
      ) as assignments,
      string_agg(
        case when c.data_type = 'ARRAY'
          then format('$1 = any (%I)', c.column_name)
          else format('%I = $1', c.column_name)
        end, ' or '
      ) as matches
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public'
      and t.table_type = 'BASE TABLE'
      and c.is_generated = 'NEVER'
      and (
        (c.data_type = 'text' and (
          c.column_name ~ '_by$'
          or c.column_name in (
            'actor', 'actor_email', 'author_email', 'user_email',
            'recipient_email', 'asker_email', 'shared_with_email'
          )
          -- lost_found_items.owner_email is the guest who lost it.
          or (c.column_name = 'owner_email' and c.table_name <> 'lost_found_items')
          or (c.column_name = 'email' and c.table_name = 'admin_message_acks')
        ))
        or (c.udt_name = '_text' and (
          -- partners.contact_emails are people outside Pyre.
          (c.column_name ~ 'emails$' and c.table_name <> 'partners')
          or (c.column_name = 'shared_with' and c.table_name = 'admin_messages')
        ))
      )
    group by c.table_name
  loop
    begin
      execute format('update public.%I set %s where %s',
        target.table_name, target.assignments, target.matches)
      using old.email, new.email;
    exception when unique_violation then
      -- The new address already has some of these (pins or settings left by an
      -- earlier login). Move the rest row by row and keep what it has.
      for stale in
        execute format('select ctid as row_id from public.%I where %s',
          target.table_name, target.matches)
        using old.email, new.email
      loop
        begin
          execute format('update public.%I set %s where ctid = $3',
            target.table_name, target.assignments)
          using old.email, new.email, stale.row_id;
        exception when unique_violation then
          null;
        end;
      end loop;
    end;
  end loop;

  -- Two JSON columns that decide something from here on: settings that list
  -- staff (who gets an alert), and suggestions still waiting for a decision
  -- (who a proposed task is for). Whole JSON strings only.
  update public.app_settings
  set value = replace(value::text, to_json(old.email)::text, to_json(new.email)::text)::jsonb
  where position(to_json(old.email)::text in value::text) > 0;

  update public.agent_suggestions
  set payload = replace(payload::text, to_json(old.email)::text, to_json(new.email)::text)::jsonb,
      edited_payload =
        replace(edited_payload::text, to_json(old.email)::text, to_json(new.email)::text)::jsonb
  where status = 'pending'
    and (position(to_json(old.email)::text in payload::text) > 0
      or position(to_json(old.email)::text in edited_payload::text) > 0);

  perform set_config('pyre.keep_updated_at', '', true);
  return null;
end;
$$;

comment on function public.staff_email_carry_records() is
  'After staff.email changes, rewrites every column that names that person by email (authors, owners, assignees, inboxes, *_by) to the new address, without touching updated_at.';

-- Only for the trigger; nobody calls it directly.
revoke all on function public.staff_email_carry_records() from public, anon, authenticated;

create trigger staff_email_carry_records
  after update of email on public.staff
  for each row
  when (old.email is not null and new.email is not null and old.email <> new.email)
  execute function public.staff_email_carry_records();
