// An artifact open beside the chat on the full Pyre Agent page: a column to
// the right of the conversation, so the person can keep asking about it (or
// have it changed) while they look at it. The page claims the split from
// artifactEvents; below lg there is no room, and ArtifactPeek's panel opens
// over the page as everywhere else.

import { useId } from 'react';
import { artifactHref } from '@/lib/pyre-agent/artifact-types';
import { CloseIcon, ExpandIcon } from '../ChatIcons';
import { artifactButtonClass } from './ArtifactControls';
import { ArtifactPanel } from './ArtifactPanel';
import { FULL_PAGE_ATTR } from './artifactEvents';
import { useArtifact } from './useArtifact';

export function ArtifactBeside({ id, onClose }: { id: string; onClose: () => void }) {
  const state = useArtifact(id);
  const titleId = useId();
  const close = (
    <button
      type="button"
      aria-label="Close artifact"
      title="Close"
      className={artifactButtonClass}
      onClick={onClose}
    >
      <CloseIcon className="h-4 w-4" />
    </button>
  );

  return (
    <aside
      aria-labelledby={titleId}
      data-testid="artifact-beside"
      className="relative hidden min-h-0 w-[min(52rem,48%)] shrink-0 flex-col overflow-hidden rounded border border-white/10 bg-[var(--pyre-black)] lg:flex"
    >
      <ArtifactPanel
        state={state}
        titleId={titleId}
        end={(artifact) => (
          <>
            <a
              href={artifactHref(artifact.id)}
              {...{ [FULL_PAGE_ATTR]: '' }}
              className={artifactButtonClass}
              aria-label="Full page"
              title="Open it as a full page"
            >
              <ExpandIcon className="h-4 w-4" />
            </a>
            {close}
          </>
        )}
      />
      {!state.artifact && <div className="absolute right-2 top-2">{close}</div>}
    </aside>
  );
}
