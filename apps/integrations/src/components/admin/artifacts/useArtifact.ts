// One artifact, kept current: read through /api/admin/agent-artifacts, read
// again when the database says it changed (the migration's broadcast on
// pyre-artifact:<id>), and on a slow poll while that channel is not up.

import { useCallback, useEffect, useRef, useState } from 'react';
import { readError } from '@/lib/client/api';
import { useBroadcastTopic } from '@/lib/client/realtime';
import { type ArtifactView, artifactTopic } from '@/lib/pyre-agent/artifact-types';

export const ARTIFACTS_API = '/api/admin/agent-artifacts';
const POLL_MS = 30_000;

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

  const live = useBroadcastTopic(id ? artifactTopic(id) : null, () => void reload());
  useEffect(() => {
    if (!id || live) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [id, live, reload]);

  const patch = useCallback((next: Partial<ArtifactView>) => {
    setArtifact((was) => (was ? { ...was, ...next } : was));
  }, []);

  return { artifact, error, loading, reload, patch };
}
