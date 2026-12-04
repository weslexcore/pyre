-- Emoji reactions on shift notes and on the comments under them.
--
-- A quick 👍 or ✅ says "seen it" or "on it" without writing a reply. A
-- reaction sits either on a note (reply_id null) or on one comment in its
-- thread (reply_id set). Each person adds a given emoji to a given note or
-- comment at most once; pressing it again takes it back.
--
-- Access is enforced in the app (/api/admin/shift-note-reactions,
-- lib/shift-notes/reactions): whoever can see a note (and, for a comment, the
-- comment itself — a private comment is the admins') may react to it and
-- sees everyone's reactions on it. Reactions go only on notes and on
-- comments, never on the events in a note's history. Removing a reaction is
-- its author's alone. The app reads and writes with the service role; the
-- RLS policies below are the admin-only convention the other shift note
-- tables follow.

create table public.shift_note_reactions (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.shift_notes (id) on delete cascade,
  -- The comment reacted to; null for a reaction on the note itself.
  reply_id uuid references public.shift_note_replies (id) on delete cascade,
  -- One emoji (possibly several code points: skin tones, ZWJ sequences).
  emoji text not null check (char_length(emoji) between 1 and 16),
  -- Email from the session, never the request body.
  author_email text not null check (char_length(author_email) between 3 and 320),
  created_at timestamptz not null default now()
);

-- One of each emoji per person per note or comment. reply_id is null for a
-- reaction on the note, so nulls must compare equal here.
create unique index shift_note_reactions_once_idx
  on public.shift_note_reactions (note_id, reply_id, emoji, author_email)
  nulls not distinct;

-- The log reads every reaction on the notes it shows, in the order given.
create index shift_note_reactions_note_idx
  on public.shift_note_reactions (note_id, created_at);

create index shift_note_reactions_reply_idx
  on public.shift_note_reactions (reply_id)
  where reply_id is not null;

alter table public.shift_note_reactions enable row level security;

create policy "admins can select shift note reactions"
  on public.shift_note_reactions for select
  using (public.is_admin());

create policy "admins can insert shift note reactions"
  on public.shift_note_reactions for insert
  with check (public.is_admin());

create policy "admins can update shift note reactions"
  on public.shift_note_reactions for update
  using (public.is_admin());

create policy "admins can delete shift note reactions"
  on public.shift_note_reactions for delete
  using (public.is_admin());

comment on table public.shift_note_reactions is
  'Emoji reactions on shift notes (reply_id null) and on comments in their threads (/admin/shift-notes). One of each emoji per person per target; visible to whoever can see the note and the comment.';

-- Live: a reaction is broadcast to the same channels as what it sits on (the
-- note's, or the private comment's admins-only channel), so the log refreshes
-- for everyone who can see it and nobody else. Same shape as the replies'
-- trigger in 20261108210759_live_notes_boards_checkins.
create or replace function public.shift_note_reactions_broadcast()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record := coalesce(new, old);
  n record;
  v_private boolean := false;
  t text;
begin
  -- A reaction cascading away with its note finds no note; the note's own
  -- DELETE broadcast covers it.
  select admin_only, author_email into n from public.shift_notes where id = r.note_id;
  if not found then
    return null;
  end if;
  if r.reply_id is not null then
    select coalesce(sr.is_private, false) into v_private
      from public.shift_note_replies sr where sr.id = r.reply_id;
    -- Likewise for a reaction cascading away with its comment.
    if not found then
      return null;
    end if;
  end if;
  foreach t in array public.shift_note_topics(n.admin_only, n.author_email, v_private) loop
    perform realtime.send(
      jsonb_build_object('kind', 'reaction', 'op', tg_op, 'note_id', r.note_id, 'reply_id', r.reply_id),
      'changed', t, true
    );
  end loop;
  return null;
end;
$$;

create trigger shift_note_reactions_broadcast
  after insert or delete on public.shift_note_reactions
  for each row execute function public.shift_note_reactions_broadcast();
