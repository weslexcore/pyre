-- Passages quoted with a Pyre Agent question. In the chat a person can
-- highlight text in the conversation and attach it to their next message;
-- the dashboard sends each passage to the agent in a <quoted-passage> block
-- ahead of the question (apps/integrations lib/knowledge/scope.ts
-- buildQuoteBlock). Until now nothing kept them, so a conversation reopened
-- later showed the question without what it was about.
--
-- The agent's audit hook records them here beside the question
-- (apps/agents agent/lib/knowledge/audit.ts), and the history hands them
-- back with the turn. The question column still holds only the person's own
-- words.

alter table public.knowledge_queries
  add column quotes jsonb not null default '[]'::jsonb
    check (jsonb_typeof(quotes) = 'array');

comment on column public.knowledge_queries.quotes is
  'Passages the asker highlighted in the conversation and attached to this question, in order: ["...", "..."]. Context for the question; the question column keeps their own words.';
