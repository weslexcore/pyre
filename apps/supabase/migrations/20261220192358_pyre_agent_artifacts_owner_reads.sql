-- Pyre Agent artifacts: live data is read with the owner's access.
--
-- 20261220172601 described an artifact's live data as read with the access
-- of whoever is looking at it. That changed before release: a read is made
-- with the access of the artifact's owner, so the people it is shared with
-- see everything it shows. Nothing in the schema enforces either rule (the
-- integrations app makes the reads with the service role), so this only
-- corrects the two table comments.

comment on table public.pyre_agent_artifacts is
  'Pages Pyre Agent built for a person (dashboards, documents) as HTML drawn in a sandboxed frame. saved_at null: it lives only in the conversation that made it. Live data is read with the owner''s access, whoever is looking.';

comment on table public.pyre_agent_artifact_shares is
  'Who a Pyre Agent artifact is shared with. The people listed open it and see it update, including the live data it reads with its owner''s access.';
