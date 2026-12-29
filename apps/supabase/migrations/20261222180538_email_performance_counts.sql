-- The numbers on the Performance view of Emails (/admin/email), counted here.
-- The page used to read the rows and count them itself, and a request returns
-- at most 1000 rows (max_rows), so every total stopped at 1000. One jsonb value
-- for the same reason: a day, template and status each could pass 1000 rows too.
--
--   sends         by UTC day, template and status, since p_since
--   suppressions  by reason: all of them, and those since p_since
--   enrollments   by journey and status; for active ones how many steps are
--                 overdue and when the next is due

create function public.email_performance_counts(p_since timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'sends', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from (
        select
          (s.sent_at at time zone 'UTC')::date as day,
          s.template,
          s.status,
          min(s.kind) as kind,
          min(s.journey_id) as journey_id,
          count(*) as sends
        from public.email_sends as s
        where s.sent_at >= p_since
        group by 1, 2, 3
      ) as x
    ),
    'suppressions', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from (
        select
          p.reason,
          count(*) as total,
          count(*) filter (where p.created_at >= p_since) as recent
        from public.email_suppressions as p
        group by 1
      ) as x
    ),
    'enrollments', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from (
        select
          e.journey_id,
          e.status,
          count(*) as people,
          count(*) filter (where e.status = 'active' and e.next_at < now()) as overdue,
          min(e.next_at) filter (where e.status = 'active') as next_due_at
        from public.journey_enrollments as e
        group by 1, 2
      ) as x
    )
  );
$$;

revoke execute on function public.email_performance_counts(timestamptz) from public, anon, authenticated;
grant execute on function public.email_performance_counts(timestamptz) to service_role;
