-- Newsletter sends: count an issue's copies straight from the send log.
--
-- An issue's sent_count and failed_count used to be added up by the send job,
-- run by run. A copy is recorded in email_sends before the issue's progress is
-- saved, so a run that died between the two (or whose progress write failed)
-- left the issue short for good: the next run found the copy already sent and
-- never counted it. The job now counts the issue's rows in email_sends every
-- time it saves progress.
--
-- Every copy of an issue has a send_key that starts newsletter:{issue id}: and
-- the job reads them with "send_key like 'newsletter:{issue id}:%'". The unique
-- index on send_key can't serve a prefix match under the database's collation,
-- so this one compares send_key byte by byte (text_pattern_ops), and holds
-- newsletter copies only.
create index if not exists email_sends_newsletter_send_key_idx
  on public.email_sends (send_key text_pattern_ops)
  where template = 'newsletter';
