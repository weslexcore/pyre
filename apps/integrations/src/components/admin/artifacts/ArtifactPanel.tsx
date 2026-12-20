// An artifact with its bar of controls, filling the space it is given: the
// body of the side panel (ArtifactPeek) and of the full page (ArtifactPage).

import { useState } from 'react';
import { timeAgo } from '@/lib/client/relativeTime';
import { ARTIFACT_KIND_LABELS, type ArtifactView } from '@/lib/pyre-agent/artifact-types';
import { RefreshIcon } from '../ChatIcons';
import { artifactButtonClass, KeepButton, ShareArtifact } from './ArtifactControls';
import { ArtifactFrame } from './ArtifactFrame';
import type { ArtifactState } from './useArtifact';

interface Props {
  state: ArtifactState;
  /** The id of the heading, for the dialog that holds it. */
  titleId?: string;
  /** Controls for the right end of the bar (Full page and Close, or Delete). */
  end?: (artifact: ArtifactView) => React.ReactNode;
}

export function ArtifactPanel({ state, titleId, end }: Props) {
  const { artifact, error, loading, patch } = state;
  const [refreshKey, setRefreshKey] = useState(0);
  if (!artifact) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-white/50">
        {loading ? 'Opening the artifact' : (error ?? 'This artifact is no longer available.')}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="artifact-panel">
      <header className="relative flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/10 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
            {ARTIFACT_KIND_LABELS[artifact.kind]}
            <span className="text-white/40">
              {artifact.role === 'viewer' ? ` · by ${artifact.ownerName}` : ''} · updated{' '}
              {timeAgo(artifact.updatedAt)}
            </span>
          </p>
          <h2 id={titleId} className="truncate text-base text-[var(--pyre-creme)]">
            {artifact.title}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={artifactButtonClass}
            aria-label="Refresh"
            title="Read its data again"
            onClick={() => setRefreshKey((key) => key + 1)}
          >
            <RefreshIcon className="h-4 w-4" />
          </button>
          <KeepButton artifact={artifact} onChange={patch} />
          <ShareArtifact artifact={artifact} onChange={patch} />
          {end?.(artifact)}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <ArtifactFrame
          artifactId={artifact.id}
          title={artifact.title}
          html={artifact.html}
          refreshKey={refreshKey}
          fill
        />
      </div>
    </div>
  );
}
