// The artifacts a person can come back to (/admin/ask/artifacts): the ones
// they kept, and the ones other people shared with them. A title opens the
// full page; Open puts it in the side panel, over this list.

import { useEffect } from 'react';
import { useCachedJson } from '@/lib/client/cachedJson';
import { timeAgo } from '@/lib/client/relativeTime';
import {
  ARTIFACT_KIND_LABELS,
  type ArtifactSummary,
  artifactHref,
} from '@/lib/pyre-agent/artifact-types';
import { ExpandIcon, SidebarIcon } from '../ChatIcons';
import { artifactButtonClass } from './ArtifactControls';
import { ARTIFACTS_CHANGED_EVENT, FULL_PAGE_ATTR, openArtifactBeside } from './artifactEvents';
import { ARTIFACTS_API } from './useArtifact';

interface Library {
  mine: ArtifactSummary[];
  shared: ArtifactSummary[];
}

function sharingLine(artifact: ArtifactSummary): string {
  if (artifact.role === 'viewer') return `Shared by ${artifact.ownerName}`;
  if (artifact.sharedWithStaff) return 'Shared with everyone on Pyre Agent';
  return 'Only you';
}

function Rows({ artifacts }: { artifacts: ArtifactSummary[] }) {
  return (
    <ul className="divide-y divide-white/10 rounded-lg border border-white/10">
      {artifacts.map((artifact) => (
        <li key={artifact.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <a
              href={artifactHref(artifact.id)}
              {...{ [FULL_PAGE_ATTR]: '' }}
              className="block truncate text-sm text-[var(--pyre-creme)] hover:underline"
            >
              {artifact.title}
            </a>
            <p className="text-xs text-white/45">
              {ARTIFACT_KIND_LABELS[artifact.kind]} · {sharingLine(artifact)} · updated{' '}
              {timeAgo(artifact.updatedAt)}
            </p>
          </div>
          <button
            type="button"
            className={artifactButtonClass}
            aria-label="Open"
            title="Open it in the side panel"
            onClick={() => openArtifactBeside(artifact.id)}
          >
            <SidebarIcon className="h-4 w-4" />
          </button>
          <a
            href={artifactHref(artifact.id)}
            {...{ [FULL_PAGE_ATTR]: '' }}
            className={artifactButtonClass}
            aria-label="Full page"
            title="Open it as a full page"
          >
            <ExpandIcon className="h-4 w-4" />
          </a>
        </li>
      ))}
    </ul>
  );
}

export function ArtifactLibrary() {
  const { data, error, reload } = useCachedJson<Library>(ARTIFACTS_API);
  useEffect(() => {
    const onChanged = () => void reload();
    window.addEventListener(ARTIFACTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ARTIFACTS_CHANGED_EVENT, onChanged);
  }, [reload]);

  if (!data) {
    return <p className="text-sm text-white/50">{error ? String(error) : 'Loading artifacts'}</p>;
  }
  return (
    <div className="space-y-8">
      <section aria-labelledby="artifacts-mine">
        <h2
          id="artifacts-mine"
          className="mb-2 font-mono text-[11px] uppercase tracking-wide text-white/50"
        >
          Yours
        </h2>
        {data.mine.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/15 px-4 py-6 text-sm text-white/55">
            Nothing kept yet. Ask Pyre Agent for a dashboard or a document ("build me a dashboard of
            revenue and labor by week", "write up a marketing plan for January"), then press Keep on
            it.
          </p>
        ) : (
          <Rows artifacts={data.mine} />
        )}
      </section>
      {data.shared.length > 0 && (
        <section aria-labelledby="artifacts-shared">
          <h2
            id="artifacts-shared"
            className="mb-2 font-mono text-[11px] uppercase tracking-wide text-white/50"
          >
            Shared with you
          </h2>
          <Rows artifacts={data.shared} />
        </section>
      )}
    </div>
  );
}
