// One artifact, kept current: read through /api/admin/agent-artifacts, read
// again when the database says it changed (the migration's broadcast on
// pyre-artifact:<id>), and on a slow poll while that channel is not up.
//
// The same artifact is often on screen twice (its card in the chat and the
// side panel over it), and a realtime topic can be joined only once. So the
// views of one artifact share one follower: the first to mount joins the
// topic and polls, and tells the others to read again; when it goes, the
// next takes over.

import { useCallback, useEffect, useRef, useState } from 'react';
import { readError } from '@/lib/client/api';
import { useBroadcastTopic } from '@/lib/client/realtime';
import type { TrailStep } from '@/lib/knowledge/trail';
import { type ArtifactView, artifactChanges, artifactTopic } from '@/lib/pyre-agent/artifact-types';

export const ARTIFACTS_API = '/api/admin/agent-artifacts';
const POLL_MS = 30_000;

interface Followers {
  /** In mount order: the first one follows for all. */
  tokens: symbol[];
  /** Told when the first changes. */
  elections: Set<() => void>;
  reloads: Map<symbol, () => void>;
}
const FOLLOWERS = new Map<string, Followers>();

function followersOf(id: string): Followers {
  let entry = FOLLOWERS.get(id);
  if (!entry) {
    entry = { tokens: [], elections: new Set(), reloads: new Map() };
    FOLLOWERS.set(id, entry);
  }
  return entry;
}

/** Every view of the artifact reads again, except `but`. */
export function reloadViews(id: string, but?: symbol): void {
  for (const [token, reload] of FOLLOWERS.get(id)?.reloads ?? []) {
    if (token !== but) reload();
  }
}

/**
 * The chat's own word that an artifact changed: when a step that made or
 * changed one finishes in the conversation on screen, every open view of it
 * (its card, the side panel) reads again at once, without waiting for the
 * database's broadcast or the poll. Steps already there when the conversation
 * was opened are history, not changes.
 */
export function useArtifactChanges(turns: { trail: TrailStep[] }[]): void {
  const seen = useRef<Set<string> | null>(null);
  const changes = artifactChanges(turns);
  const key = changes.map((change) => change.callId).join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: key stands for changes
  useEffect(() => {
    const first = seen.current === null;
    const known = seen.current ?? new Set<string>();
    seen.current = known;
    for (const change of changes) {
      if (known.has(change.callId)) continue;
      known.add(change.callId);
      if (!first) reloadViews(change.id);
    }
  }, [key]);
}

export interface ArtifactState {
  artifact: ArtifactView | null;
  /** Set when it could not be read (gone, or not theirs to open). */
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
  /** Replace what is shown with what a change returned (everything but the page). */
  patch: (next: Partial<ArtifactView>) => void;
}

export function useArtifact(id: string | null): ArtifactState {
  const [artifact, setArtifact] = useState<ArtifactView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(id !== null);
  const idRef = useRef(id);
  idRef.current = id;

  const reload = useCallback(async () => {
    const wanted = idRef.current;
    if (!wanted) return;
    try {
      const res = await fetch(`${ARTIFACTS_API}?id=${encodeURIComponent(wanted)}`);
      if (idRef.current !== wanted) return;
      if (!res.ok) {
        setError(
          res.status === 404 ? 'This artifact is no longer available.' : await readError(res)
        );
        setArtifact(null);
        return;
      }
      const body = (await res.json()) as { artifact: ArtifactView };
      setError(null);
      // The same version keeps the same object, so the frame is not redrawn.
      setArtifact((was) =>
        was && was.id === body.artifact.id && was.updatedAt === body.artifact.updatedAt
          ? was
          : body.artifact
      );
    } catch {
      // Offline for a moment: what is on screen stays.
    } finally {
      if (idRef.current === wanted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setArtifact(null);
    setError(null);
    setLoading(id !== null);
    if (id) void reload();
  }, [id, reload]);

  // Whether this view is the one following the artifact for all of them.
  const [token] = useState(() => Symbol('artifact-view'));
  const [leads, setLeads] = useState(false);
  useEffect(() => {
    if (!id) return;
    const entry = followersOf(id);
    const elect = () => setLeads(entry.tokens[0] === token);
    entry.tokens.push(token);
    entry.elections.add(elect);
    entry.reloads.set(token, () => void reload());
    elect();
    return () => {
      entry.tokens = entry.tokens.filter((other) => other !== token);
      entry.elections.delete(elect);
      entry.reloads.delete(token);
      setLeads(false);
      if (entry.tokens.length === 0) FOLLOWERS.delete(id);
      else for (const other of entry.elections) other();
    };
  }, [id, token, reload]);

  const live = useBroadcastTopic(id && leads ? artifactTopic(id) : null, () => {
    if (id) reloadViews(id);
  });
  useEffect(() => {
    if (!id || !leads || live) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) reloadViews(id);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [id, leads, live]);

  const patch = useCallback(
    (next: Partial<ArtifactView>) => {
      setArtifact((was) => (was ? { ...was, ...next } : was));
      // Kept or shared in one view: the others show it too.
      if (idRef.current) reloadViews(idRef.current, token);
    },
    [token]
  );

  return { artifact, error, loading, reload, patch };
}
