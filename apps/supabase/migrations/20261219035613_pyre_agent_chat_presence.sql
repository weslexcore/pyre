-- Typing indicators in a shared Pyre Agent conversation. The people in one
-- already listen on its private Realtime topic pyre-chat:<conversation id>
-- for changes to its log; with Presence on the same topic each of them also
-- announces whether they are typing, and the chat shows who is.
--
-- Presence needs two things the broadcast-only policy did not give: reading
-- presence messages on the topic, and publishing one's own. Both are for the
-- same people as before (public.may_follow_pyre_chat): the conversation's
-- owner and the people it is shared with. Broadcast stays database-only.

create policy "people in a shared pyre agent conversation receive its presence"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension = 'presence'
    and realtime.topic() like 'pyre-chat:%'
    and public.may_follow_pyre_chat(substring(realtime.topic() from 11))
  );

create policy "people in a shared pyre agent conversation publish presence"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.messages.extension = 'presence'
    and realtime.topic() like 'pyre-chat:%'
    and public.may_follow_pyre_chat(substring(realtime.topic() from 11))
  );
