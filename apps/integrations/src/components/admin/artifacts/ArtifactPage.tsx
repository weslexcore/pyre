// One artifact as a full page (/admin/ask/artifacts/<id>): the same panel
// the side panel shows, given the whole window, plus what only its own page
// offers its owner: rename and delete.

import { useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { ARTIFACTS_HREF, type ArtifactSummary } from '@/lib/pyre-agent/artifact-types';
import { goToPage } from '@/lib/pyre-agent/open-page';
import { EditIcon, TrashIcon } from '../ChatIcons';
import { artifactButtonClass } from './ArtifactControls';
import { ArtifactPanel } from './ArtifactPanel';
import { announceArtifactsChanged } from './artifactEvents';
import { ARTIFACTS_API, useArtifact } from './useArtifact';

export function ArtifactPage({ id }: { id: string }) {
  const state = useArtifact(id);
  const [notice, setNotice] = useState<string | null>(null);

  const rename = async (current: string) => {
    const title = window.prompt('Name this artifact', current)?.trim();
    if (!title || title === current) return;
    try {
      const result = await sendJson<{ artifact: ArtifactSummary }>(ARTIFACTS_API, 'POST', {
        id,
        action: 'rename',
        title,
      });
      state.patch(result.artifact);
      announceArtifactsChanged();
      setNotice(null);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not rename it');
    }
  };

  const remove = async (title: string) => {
    if (!window.confirm(`Delete "${title}"? Everyone it is shared with loses it too.`)) return;
    try {
      await sendJson(ARTIFACTS_API, 'POST', { id, action: 'delete' });
      announceArtifactsChanged();
      goToPage(ARTIFACTS_HREF);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not delete it');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <nav className="shrink-0 px-4 pt-3">
        <a
          href={ARTIFACTS_HREF}
          className="font-mono text-[11px] uppercase tracking-wide text-[var(--pyre-gold)] hover:underline"
        >
          ← Artifacts
        </a>
      </nav>
      {notice && (
        <p role="alert" className="px-4 pt-2 text-xs text-[var(--pyre-red)]">
          {notice}
        </p>
      )}
      <ArtifactPanel
        state={state}
        end={(artifact) =>
          artifact.role === 'owner' ? (
            <>
              <button
                type="button"
                className={artifactButtonClass}
                title="Rename"
                aria-label="Rename"
                onClick={() => void rename(artifact.title)}
              >
                <EditIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                className={`${artifactButtonClass} hover:border-[var(--pyre-red)] hover:text-[var(--pyre-red)]`}
                title="Delete"
                aria-label="Delete"
                onClick={() => void remove(artifact.title)}
              >
                <TrashIcon className="h-4 w-4" />
              </button>
            </>
          ) : null
        }
      />
    </div>
  );
}
