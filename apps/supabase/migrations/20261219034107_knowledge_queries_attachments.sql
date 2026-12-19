-- Files sent with a Pyre Agent question. In the chat a person can attach
-- images, PDFs and text files to a message; the dashboard hands them to the
-- agent with the question for that turn and does not store them. What is
-- kept is that they were there: the name of each file, recorded here beside
-- the question by the agent's audit hook (apps/agents
-- agent/lib/knowledge/audit.ts, from the <attached-files> block the
-- dashboard writes ahead of the question), so the audit log and a reopened
-- conversation show which files a question came with.

alter table public.knowledge_queries
  add column attachments jsonb not null default '[]'::jsonb
    check (jsonb_typeof(attachments) = 'array');

comment on column public.knowledge_queries.attachments is
  'Names of the files the asker attached to this question, in order: ["report.pdf", "tub.jpg"]. The files themselves are sent to the agent for the turn and not stored.';
