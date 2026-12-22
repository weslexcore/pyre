-- The images and PDFs people attach to Pyre Agent questions are now kept, so
-- a reopened conversation shows the photo again and, in a shared one, the
-- other people see it too. Until now only the names were recorded.
--
-- Objects live in the private pyre-agent-media bucket, written by the Ask
-- route (apps/integrations /api/admin/knowledge-ask) when a question is sent
-- and read only through /api/admin/knowledge-file, which mints a short-lived
-- signed URL for the conversation's owner and the people it is shared with.
-- Nothing in the bucket is publicly readable, and there are no storage
-- policies: access is service-role, gated in the route.
--
-- knowledge_queries.attachments keeps its shape (a JSON array, one entry per
-- file, in order); an entry is now either a name, as before (a text file,
-- whose contents went into the message), or {"name": ..., "path": ...} for a
-- stored object.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pyre-agent-media',
  'pyre-agent-media',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']
)
on conflict (id) do nothing;

comment on column public.knowledge_queries.attachments is
  'The files the asker attached to this question, in order. Each entry is a file name ("log.csv": a text file, sent as text and not stored) or {"name": "tub.jpg", "path": "..."} for an image or PDF kept in the private pyre-agent-media bucket.';
