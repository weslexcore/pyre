-- Pyre Agent artifacts: archiving.
--
-- An artifact's owner can put it away without deleting it: an archived
-- artifact leaves their lists and the lists of the people it is shared with,
-- still opens by its address, and comes back when they restore it. An
-- artifact that was never kept and is archived is no longer swept away with
-- its conversation (the integrations app prunes only the ones that are
-- neither kept nor archived).

alter table public.pyre_agent_artifacts
  add column archived_at timestamptz;

comment on column public.pyre_agent_artifacts.archived_at is
  'When its owner archived it: out of the lists, kept, and restorable. Null while it is in use.';
