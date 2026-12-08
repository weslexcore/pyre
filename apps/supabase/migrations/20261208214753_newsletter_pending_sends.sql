-- Newsletter sends: tell a copy that is on its way apart from one that went out.
--
-- The send job claims each person's copy in email_sends before it calls
-- Resend. Until now a claim was written as status 'sent', so a claim whose
-- call never came back (the function died, or Resend's answer was lost) read
-- as a delivered copy: the next run skipped those people and moved on.
--
-- A claim is now 'pending' until Resend answers, and carries the batch's
-- Resend idempotency key in batch_key. A run first settles the pending batches
-- an earlier run left behind, by sending the same people again under the same
-- key: Resend answers with the first call's result if it got it, and sends the
-- batch if it did not. Nobody is skipped and nobody gets a second copy, even
-- when the mailing list changed in between.

-- 'pending' joins the statuses a send can have. Only newsletter copies use it.
alter table public.email_sends
  drop constraint if exists email_sends_status_check;

alter table public.email_sends
  add constraint email_sends_status_check
  check (status in ('pending', 'sent', 'skipped', 'suppressed', 'failed'));

-- nullable: only newsletter copies are sent in batches
alter table public.email_sends
  add column if not exists batch_key text;

comment on column public.email_sends.batch_key is
  'Resend idempotency key of the batch this copy went out in (newsletter-{newsletter id}-{uuid}). Null for emails sent one at a time.';

comment on column public.email_sends.status is
  'pending: claimed for a batch Resend has not answered for yet (newsletters only). sent, failed, skipped, suppressed: the final outcome.';

-- "Which batches of this issue are still unanswered?" Read at the start of
-- every send run. Only pending rows are indexed, so it stays a handful of rows.
create index if not exists email_sends_pending_batch_idx
  on public.email_sends (batch_key)
  where status = 'pending';
