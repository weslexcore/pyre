-- Which model answered each Pyre Agent question, and what it cost. People pick
-- the model per message in the chat (low = Haiku, medium = Sonnet, high =
-- Opus), and the question log (/admin/ask/log) compares the three on time and
-- cost, so both have to be kept with the question.
--
-- A question takes several model calls, and the agent can hand parts of the
-- work to helpers on other models that run at the same time. So each call (or
-- helper) is a row of its own, written once under a key: nothing is
-- read and written back, so calls that finish together cannot lose each
-- other's numbers, and a step that is run again replaces its own row.

alter table public.knowledge_queries
  add column model text check (model is null or char_length(model) <= 120);

comment on column public.knowledge_queries.model is
  'The AI Gateway model id that answered the question ("anthropic/claude-opus-5.5"). Null on questions from before this was kept.';

create table public.knowledge_model_calls (
  id uuid primary key default gen_random_uuid(),
  -- The question, as knowledge_queries keys it. Not a foreign key: the agent
  -- writes both, in no guaranteed order.
  session_id text not null check (char_length(session_id) <= 200),
  turn_id text not null check (char_length(turn_id) <= 200),
  -- What within the turn this was: "step:3", or "helper:<tool call>:0".
  call_key text not null check (char_length(call_key) <= 300),
  model text not null check (char_length(model) <= 120),
  -- What a helper was asked to do, in a few words; null for the agent's own calls.
  helper text check (helper is null or char_length(helper) <= 120),
  -- As AI Gateway reports them; null when it did not.
  cost_usd numeric check (cost_usd is null or cost_usd >= 0),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  created_at timestamptz not null default now(),
  constraint knowledge_model_calls_key unique (session_id, turn_id, call_key)
);

alter table public.knowledge_model_calls enable row level security;

create policy "admins can select knowledge model calls"
  on public.knowledge_model_calls for select
  to authenticated
  using (public.is_admin());

-- New tables don't inherit the service-role grants the apps rely on.
grant select, insert, update, delete on public.knowledge_model_calls to service_role;

comment on table public.knowledge_model_calls is
  'What each model call behind a Pyre Agent question used: one row per step of the agent, and one per helper it handed work to.';

-- The comparison over the question log: per answering model, how many questions
-- it answered since a moment, the middle time to answer, and the average cost
-- of a question with its helpers included.
create function public.knowledge_model_comparison(since timestamptz)
returns table (
  model text,
  answers bigint,
  median_seconds double precision,
  average_cost_usd numeric
)
language sql
stable
set search_path = public
as $$
  select
    q.model,
    count(*),
    percentile_cont(0.5) within group (
      order by extract(epoch from (q.answered_at - q.asked_at))
    ),
    avg(c.cost_usd)
  from public.knowledge_queries q
  left join lateral (
    select sum(m.cost_usd) as cost_usd
    from public.knowledge_model_calls m
    where m.session_id = q.session_id and m.turn_id = q.turn_id
  ) c on true
  where q.model is not null
    and q.status = 'answered'
    and q.answered_at is not null
    and q.asked_at >= since
  group by q.model;
$$;

revoke execute on function public.knowledge_model_comparison(timestamptz) from public, anon, authenticated;
grant execute on function public.knowledge_model_comparison(timestamptz) to service_role;
