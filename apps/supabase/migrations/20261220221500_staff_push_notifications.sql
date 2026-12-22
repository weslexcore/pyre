-- Push notifications for the /admin inbox, and a second switch per kind.
--
-- Until now a notification only reached someone when they next looked at the
-- dashboard (the bell, /admin/notifications). This lets each person turn on
-- Web Push on any device they use the dashboard from (a phone with the app
-- on its home screen, a laptop browser), so the notifications they choose
-- also arrive as a system notification there.
--
-- 1. staff_push_subscriptions — one row per device that turned push on: the
--    push service endpoint and the two keys the browser gave us
--    (PushSubscription.toJSON()). Keyed by endpoint, since a browser has one
--    endpoint whatever account is signed in: turning push on as someone else
--    moves the row to them. Rows the push service reports gone (404/410) are
--    deleted by the sender (lib/notifications/push).
-- 2. staff_notification_prefs.push_muted_kinds — the kinds a person keeps in
--    their inbox but does not want pushed. Opt-out like muted_kinds: once a
--    device is on, every kind that reaches the inbox is pushed until
--    switched off. A kind muted from the inbox is never pushed. Unlike
--    muted_kinds, the always-on kinds (admin messages, mentions) may be
--    switched off here: they still land in the inbox.
-- 3. A new kind, agent_alert: a heads-up Pyre Agent sends the person it is
--    working for when they ask (from a chat, a routine or a task).
--
-- App access is service-role (bypasses RLS); the policies are the admin-only
-- forward-looking convention the other admin tables follow.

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
      'agent_alert'
    )
  );

comment on column public.staff_notifications.kind is
  'What kind of event this is: admin_message, message_reply, mention (someone named you with @ in a message, reply, comment, or note), sop_updated, schedule_change, shift_note_reply, sub_request, goal_activity, agent_suggestion, inventory_low, agent_routine, lost_found_claim (a guest claimed a lost-and-found item), agent_alert (a heads-up Pyre Agent sent you). Drives the chip and the per-kind preferences.';

alter table public.staff_notification_prefs
  add column push_muted_kinds text[] not null default '{}'
    check (coalesce(array_length(push_muted_kinds, 1), 0) <= 50);

comment on column public.staff_notification_prefs.push_muted_kinds is
  'Kinds this person keeps in their inbox but does not want sent as a push notification. Empty means every delivered kind is pushed to their devices.';

create table public.staff_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  -- Whose device (staff email, lowercased).
  user_email text not null check (char_length(user_email) between 3 and 320),
  -- The push service URL for this browser (PushSubscription.endpoint).
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  -- The browser's P-256 public key and auth secret, base64url.
  p256dh text not null check (char_length(p256dh) between 1 and 200),
  auth text not null check (char_length(auth) between 1 and 100),
  -- A short description of the device, shown on the preferences panel.
  device_label text not null default '' check (char_length(device_label) <= 120),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  -- Consecutive failed sends that were not "gone"; reset on success.
  failure_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Sending looks devices up by person.
create index staff_push_subscriptions_user_idx
  on public.staff_push_subscriptions (user_email);

create trigger staff_push_subscriptions_set_updated_at
  before update on public.staff_push_subscriptions
  for each row execute function public.set_updated_at();

alter table public.staff_push_subscriptions enable row level security;

create policy "admins can select staff push subscriptions"
  on public.staff_push_subscriptions for select
  using (public.is_admin());

create policy "admins can insert staff push subscriptions"
  on public.staff_push_subscriptions for insert
  with check (public.is_admin());

create policy "admins can update staff push subscriptions"
  on public.staff_push_subscriptions for update
  using (public.is_admin())
  with check (public.is_admin());

create policy "admins can delete staff push subscriptions"
  on public.staff_push_subscriptions for delete
  using (public.is_admin());

comment on table public.staff_push_subscriptions is
  'Web Push subscriptions for the /admin dashboard: one row per device a person turned push on for. Written by /api/admin/push-subscriptions, read by the notifier (lib/notifications/push).';
