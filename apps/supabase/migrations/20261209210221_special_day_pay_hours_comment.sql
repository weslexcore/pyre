-- Special-day pay covers the special day's hours, not the whole date.
--
-- 20261209164445 described schedule_events.pay_mode as extra pay for every
-- hour worked on the days a special day lands on. The rule is narrower: a
-- special day with times (starts_at / ends_at) pays its rule only for the
-- hours worked between them; one without times (all day) pays it for every
-- hour worked that date. No data changes; the comment now says so.

comment on column public.schedule_events.pay_mode is
  'Extra pay for hours worked inside this special day: between starts_at and ends_at, or all day when it has no times. multiplier (of each person''s pay_rate) or rate (a set hourly rate, never below the person''s own). Null = normal pay.';
