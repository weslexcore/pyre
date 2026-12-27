-- Reminders on tasks.
--
-- A due date says which day a card is due; nothing tells anyone when to pick
-- it up. "Remind me in an hour to call Laurent", "remind me next week to
-- follow up on the tent zipper", "remind me tomorrow to call the glass shop":
-- a moment, not a day, and a nudge that reaches the person wherever they are.
-- Pyre Agent sets these from a chat; anyone can set one on a card's drawer.
--
-- So each card can hold one reminder:
--
--   * board_cards.remind_at       — the moment it goes off. Null = no reminder.
--   * board_cards.remind_channels — how it reaches people: 'notification'
--                                   (the inbox, and a push to every device
--                                   they turned push on for) and/or 'email'.
--   * board_cards.remind_emails   — who hears it, lowercased. The route
--                                   fills in whoever set it when nobody is
--                                   named ("remind me").
--   * board_cards.remind_set_by   — who set it, so the reminder can say
--                                   "Wes asked to remind you" when it was
--                                   set for someone else.
--   * board_cards.reminded_at     — when it went off. Delivery claims the
--                                   reminder by setting this (only while it
--                                   is null), so a QStash retry and the
--                                   hourly sweep racing it send it once.
--                                   Setting a new time clears it.
--
-- Delivery is lib/boards/reminders.ts: a delayed QStash message to
-- /api/boards/reminders/run at remind_at, and the hourly cron job
-- board-reminders as the backstop for anything a message missed. A card that
-- is finished when its reminder comes due is not reminded about.
--
-- remind_emails and remind_set_by follow the staff email-change trigger by
-- name (*emails, *_by), so nothing more is needed there.
--
-- And a notification kind, task_reminder, for the inbox chip and the push
-- switch.

begin;

alter table public.board_cards
  add column remind_at timestamptz,
  add column remind_channels text[] not null default '{notification}'
    check (
      cardinality(remind_channels) between 1 and 2
      and remind_channels <@ array['notification', 'email']::text[]
    ),
  add column remind_emails text[] not null default '{}'
    check (cardinality(remind_emails) <= 20),
  add column remind_set_by text
    check (remind_set_by is null or char_length(remind_set_by) between 3 and 320),
  add column reminded_at timestamptz;

-- The sweep: reminders still waiting to go off, soonest first.
create index board_cards_remind_due_idx
  on public.board_cards (remind_at)
  where remind_at is not null and reminded_at is null;

comment on column public.board_cards.remind_at is
  'When this card''s reminder goes off. Null for no reminder. Delivered by lib/boards/reminders.ts.';
comment on column public.board_cards.remind_channels is
  'How the reminder reaches people: notification (inbox and push) and/or email.';
comment on column public.board_cards.remind_emails is
  'Who the reminder goes to, lowercased. Filled with whoever set it when nobody was named.';
comment on column public.board_cards.remind_set_by is
  'Who set the reminder (staff email).';
comment on column public.board_cards.reminded_at is
  'When the reminder went off (or was settled without sending, for a finished card). Null while it is still waiting; a new remind_at clears it.';

alter table public.staff_notifications drop constraint staff_notifications_kind_check;
alter table public.staff_notifications
  add constraint staff_notifications_kind_check check (
    kind in (
      'admin_message',
      'message_reply',
      'mention',
      'sop_updated',
      'schedule_change',
      'shift_note_reply',
      'sub_request',
      'goal_activity',
      'agent_suggestion',
      'inventory_low',
      'agent_routine',
      'lost_found_claim',
      'agent_alert',
      'task_reminder'
    )
  );

comment on column public.staff_notifications.kind is
  'What kind of event this is: admin_message, message_reply, mention (someone named you with @ in a message, reply, comment, or note), sop_updated, schedule_change, shift_note_reply, sub_request, goal_activity, agent_suggestion, inventory_low, agent_routine, lost_found_claim (a guest claimed a lost-and-found item), agent_alert (a heads-up Pyre Agent sent you), task_reminder (a reminder set on a card came due). Drives the chip and the per-kind preferences.';

commit;
