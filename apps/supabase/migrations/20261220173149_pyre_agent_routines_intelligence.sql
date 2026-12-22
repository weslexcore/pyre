-- Which model a Pyre Agent routine runs on, chosen when it is made or edited:
-- low = Haiku, medium = Sonnet, high = Opus, the same three levels as the
-- chat's Intelligence choice (apps/integrations lib/knowledge/intelligence).
-- Routines saved before this ran on Opus, so they stay on high.

alter table public.pyre_agent_routines
  add column intelligence text not null default 'high'
    check (intelligence in ('low', 'medium', 'high'));

comment on column public.pyre_agent_routines.intelligence is
  'The model level the routine runs at: low (Haiku), medium (Sonnet) or high (Opus).';
