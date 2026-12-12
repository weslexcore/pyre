-- Lost-and-found claim alerts in the bell. When a guest confirms "Yes, that's
-- mine", the people chosen on /admin/settings (Lost & Found) are told by
-- email, in-app notification, or both. The in-app half is a staff_notifications
-- row under its own kind, so each person can switch it off in their
-- preferences without losing the email (lib/notifications/types).
--
-- No new columns: the row points at the item page and its source is the
-- lost_found_notices row the guest answered.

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
      'lost_found_claim'
    )
  );

comment on column public.staff_notifications.kind is
  'What kind of event this is: admin_message, message_reply, mention (someone named you with @ in a message, reply, comment, or note), sop_updated, schedule_change, shift_note_reply, sub_request, goal_activity, agent_suggestion, inventory_low, agent_routine, lost_found_claim (a guest claimed a lost-and-found item). Drives the chip and the per-kind preferences.';
