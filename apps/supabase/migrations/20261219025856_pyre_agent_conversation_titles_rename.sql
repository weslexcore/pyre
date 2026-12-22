-- Renaming a Pyre Agent conversation. pyre_agent_conversation_titles was
-- written once per conversation by a small model (20261219025505); its owner
-- can now click the title in the chat and type their own, which replaces the
-- row's title. That is an update, which the table did not allow.
--
-- A title someone typed carries model = 'manual', so it can be told from a
-- written one. Written by apps/integrations /api/admin/knowledge-history
-- (action "rename").

create policy "admins can update pyre agent conversation titles"
  on public.pyre_agent_conversation_titles for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant update on public.pyre_agent_conversation_titles to service_role;

comment on column public.pyre_agent_conversation_titles.model is
  'The model that wrote the title, or ''manual'' when its owner typed it.';
