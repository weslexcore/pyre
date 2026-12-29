-- Pyre Agent answers with Sonnet (medium) unless someone picks another model,
-- in the chat and on routines alike (apps/integrations
-- lib/knowledge/intelligence). Only the default for new routines changes:
-- routines already saved keep the model they have.

alter table public.pyre_agent_routines
  alter column intelligence set default 'medium';
