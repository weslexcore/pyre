-- staff_push_subscriptions (20261220221500) was created without a grant to
-- service_role, which new tables do not inherit: the notifier and
-- /api/admin/push-subscriptions read and write it with the service role, so
-- subscribing failed and no push was ever sent. Its policies also applied to
-- every role; they are for signed-in admins only.

grant select, insert, update, delete on public.staff_push_subscriptions to service_role;

drop policy if exists "admins can select staff push subscriptions" on public.staff_push_subscriptions;
drop policy if exists "admins can insert staff push subscriptions" on public.staff_push_subscriptions;
drop policy if exists "admins can update staff push subscriptions" on public.staff_push_subscriptions;
drop policy if exists "admins can delete staff push subscriptions" on public.staff_push_subscriptions;

create policy "admins can select staff push subscriptions"
  on public.staff_push_subscriptions for select
  to authenticated
  using (public.is_admin());

create policy "admins can insert staff push subscriptions"
  on public.staff_push_subscriptions for insert
  to authenticated
  with check (public.is_admin());

create policy "admins can update staff push subscriptions"
  on public.staff_push_subscriptions for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "admins can delete staff push subscriptions"
  on public.staff_push_subscriptions for delete
  to authenticated
  using (public.is_admin());
