// The artifacts a person can come back to (/admin/ask/artifacts): the ones
// they kept; the ones they have not kept yet, each with when it expires, to
// keep, archive or delete; the ones other people shared with them; and the
// ones they archived, to restore or delete. A title opens the full page;
// Open puts it in the side panel, over this list.

import { useEffect, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { timeAgo } from '@/lib/client/relativeTime';
import {
  ARTIFACT_UNSAVED_DAYS,
  type ArtifactSummary,
  artifactHref,
  expiryLabel,
} from '@/lib/pyre-agent/artifact-types';
import {
  ArchiveIcon,
  BookmarkIcon,
  ExpandIcon,
  RestoreIcon,
  SidebarIcon,
  TrashIcon,
} from '../ChatIcons';
import { artifactButtonClass, ChatAboutArtifact, PinArtifact } from './ArtifactControls';
import { ArtifactKindIcon } from './ArtifactKindIcon';
import {
  ARTIFACTS_CHANGED_EVENT,
  announceArtifactsChanged,
  FULL_PAGE_ATTR,
  openArtifactBeside,
} from './artifactEvents';
import { ARTIFACTS_API } from './useArtifact';

interface Library {
  mine: ArtifactSummary[];
  /** Not kept yet: each goes with its conversation when it expires. */
  unsaved: ArtifactSummary[];
  archived: ArtifactSummary[];
  shared: ArtifactSummary[];
}

function sharingLine(artifact: ArtifactSummary): string {
  if (artifact.role === 'viewer') return `Shared by ${artifact.ownerName}`;
  if (artifact.sharedWithStaff) return 'Shared with everyone on Pyre Agent';
  return 'Only you';
}

const dangerClass = `${artifactButtonClass} hover:border-[var(--pyre-red)] hover:text-[var(--pyre-red)]`;

function Row({
  artifact,
  onError,
}: {
  artifact: ArtifactSummary;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const owner = artifact.role === 'owner';

  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    onError(null);
    try {
      await sendJson(ARTIFACTS_API, 'POST', { id: artifact.id, action, ...extra });
      announceArtifactsChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : 'That did not go through');
    } finally {
      setBusy(false);
    }
  };
  const remove = () => {
    if (window.confirm(`Delete "${artifact.title}"? Everyone it is shared with loses it too.`)) {
      void run('delete');
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 basis-48 items-start gap-2.5">
        <span className="mt-0.5 text-[var(--pyre-gold)]">
          <ArtifactKindIcon kind={artifact.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <a
            href={artifactHref(artifact.id)}
            {...{ [FULL_PAGE_ATTR]: '' }}
            className="block truncate text-sm text-[var(--pyre-creme)] hover:underline"
          >
            {artifact.title}
          </a>
          <p className="text-xs text-white/45">
            {sharingLine(artifact)} · updated {timeAgo(artifact.updatedAt)}
            {artifact.expiresAt && (
              <span className="text-[var(--pyre-gold)]/80" data-testid="artifact-expiry">
                {' '}
                · {expiryLabel(artifact.expiresAt)}
              </span>
            )}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {owner && !artifact.saved && !artifact.archived && (
          <button
            type="button"
            className={`${artifactButtonClass} border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)]`}
            aria-label="Keep"
            title="Keep it, so it does not expire"
            disabled={busy}
            onClick={() => void run('save')}
          >
            <BookmarkIcon className="h-4 w-4" />
          </button>
        )}
        {owner &&
          (artifact.archived ? (
            <button
              type="button"
              className={artifactButtonClass}
              aria-label="Restore"
              title="Bring it back out of the archive"
              disabled={busy}
              onClick={() => void run('archive', { on: false })}
            >
              <RestoreIcon className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              className={artifactButtonClass}
              aria-label="Archive"
              title="Put it away without deleting it"
              disabled={busy}
              onClick={() => void run('archive', { on: true })}
            >
              <ArchiveIcon className="h-4 w-4" />
            </button>
          ))}
        {owner && (
          <button
            type="button"
            className={dangerClass}
            aria-label="Delete"
            title="Delete it for good"
            disabled={busy}
            onClick={remove}
          >
            <TrashIcon className="h-4 w-4" />
          </button>
        )}
        <ChatAboutArtifact artifact={artifact} />
        <PinArtifact artifact={artifact} />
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
      </div>
    </li>
  );
}

function Section({
  id,
  title,
  note,
  artifacts,
  onError,
}: {
  id: string;
  title: string;
  note?: string;
  artifacts: ArtifactSummary[];
  onError: (message: string | null) => void;
}) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-1 font-mono text-[11px] uppercase tracking-wide text-white/50">
        {title}
      </h2>
      {note && <p className="mb-2 text-xs text-white/45">{note}</p>}
      <ul className="divide-y divide-white/10 rounded-lg border border-white/10">
        {artifacts.map((artifact) => (
          <Row key={artifact.id} artifact={artifact} onError={onError} />
        ))}
      </ul>
    </section>
  );
}

export function ArtifactLibrary() {
  const { data, error, reload } = useCachedJson<Library>(ARTIFACTS_API);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const onChanged = () => void reload();
    window.addEventListener(ARTIFACTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ARTIFACTS_CHANGED_EVENT, onChanged);
  }, [reload]);

  if (!data) {
    return <p className="text-sm text-white/50">{error ? String(error) : 'Loading artifacts'}</p>;
  }
  const unsaved = data.unsaved ?? [];
  const archived = data.archived ?? [];
  return (
    <div className="space-y-8">
      {failed && (
        <p role="alert" className="text-sm text-[var(--pyre-red)]">
          {failed}
        </p>
      )}
      {data.mine.length === 0 ? (
        <section aria-labelledby="artifacts-mine">
          <h2
            id="artifacts-mine"
            className="mb-2 font-mono text-[11px] uppercase tracking-wide text-white/50"
          >
            Yours
          </h2>
          <p className="rounded-lg border border-dashed border-white/15 px-4 py-6 text-sm text-white/55">
            Nothing kept yet. Ask Pyre Agent for a dashboard or a document ("build me a dashboard of
            revenue and labor by week", "write up a marketing plan for January"), then press Keep on
            it.
          </p>
        </section>
      ) : (
        <Section id="artifacts-mine" title="Yours" artifacts={data.mine} onError={setFailed} />
      )}
      {unsaved.length > 0 && (
        <Section
          id="artifacts-unsaved"
          title="Not kept yet"
          note={`These live in the conversation that made them and expire ${ARTIFACT_UNSAVED_DAYS} days after their last change. Keep the ones you want.`}
          artifacts={unsaved}
          onError={setFailed}
        />
      )}
      {data.shared.length > 0 && (
        <Section
          id="artifacts-shared"
          title="Shared with you"
          artifacts={data.shared}
          onError={setFailed}
        />
      )}
      {archived.length > 0 && (
        <Section
          id="artifacts-archived"
          title="Archived"
          note="Put away, not deleted: they do not expire, and their addresses still open them."
          artifacts={archived}
          onError={setFailed}
        />
      )}
    </div>
  );
}
